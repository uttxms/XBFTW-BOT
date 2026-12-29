import { Prisma, type Database } from '../../core/database.js';
import { addDays, dayKey, startOfDay } from '../../core/time.js';
import type { SettingsService } from '../../services/settings.js';

export const PERIODS = { day: 'Today', week: 'Last 7 days', month: 'Last 30 days', all: 'All time' } as const;
export type Period = keyof typeof PERIODS;
export const isPeriod = (value: unknown): value is Period => typeof value === 'string' && value in PERIODS;

export const METRICS = {
  messages: 'Messages',
  voice: 'Voice time',
  games: 'Game time',
  watching: 'Watch time on Jellyfin',
  online: 'Online time',
  reactions: 'Reactions given',
  streak: 'Current streak',
  tenure: 'Time in server',
} as const;
export type Metric = keyof typeof METRICS;
export const isMetric = (value: unknown): value is Metric => typeof value === 'string' && value in METRICS;
/** These describe the present and have no period. */
export const TIMELESS_METRICS: ReadonlySet<Metric> = new Set(['streak', 'tenure']);

const PERIOD_DAYS: Record<Exclude<Period, 'all'>, number> = { day: 1, week: 7, month: 30 };

export interface Coverage {
  observingSince: Date;
  /** Seconds within the period in which the bot was not watching. */
  missedSeconds: number;
}

/** Answers questions about recorded activity. Every query is limited to one server. */
export class StatsService {
  constructor(
    private readonly db: Database,
    private readonly settings: SettingsService,
  ) {}

  /** The first calendar day of a period in the server's time zone. */
  firstDay(guildId: string, period: Period): Date {
    if (period === 'all') return new Date(0);
    const today = dayKey(Date.now(), this.settings.get(guildId).timezone);
    return new Date(`${addDays(today, 1 - PERIOD_DAYS[period])}T00:00:00Z`);
  }

  /** The instant at which a period starts. */
  startsAt(guildId: string, period: Period): Date {
    if (period === 'all') return new Date(0);
    const day = this.firstDay(guildId, period).toISOString().slice(0, 10);
    return new Date(startOfDay(day, this.settings.get(guildId).timezone));
  }

  async coverage(guildId: string, period: Period): Promise<Coverage> {
    return this.coverageBetween(guildId, this.startsAt(guildId, period), new Date());
  }

  private async coverageBetween(guildId: string, from: Date, to: Date): Promise<Coverage> {
    const [guild, [gap]] = await Promise.all([
      this.db.guild.findUniqueOrThrow({ where: { id: guildId }, select: { observingSince: true } }),
      this.db.$queryRaw<Array<{ seconds: number }>>`
        SELECT COALESCE(SUM(EXTRACT(EPOCH FROM LEAST(ended_at, ${to}) - GREATEST(started_at, ${from}))), 0)::float8 AS seconds
        FROM observation_gaps WHERE guild_id = ${guildId} AND ended_at > ${from} AND started_at < ${to}`,
    ]);
    return { observingSince: guild.observingSince, missedSeconds: Math.round(gap?.seconds ?? 0) };
  }

  async memberTotals(guildId: string, userId: string, period: Period) {
    const { _sum } = await this.db.dailyUserStat.aggregate({
      where: { guildId, userId, day: { gte: this.firstDay(guildId, period) } },
      _sum: {
        messages: true,
        replies: true,
        attachments: true,
        edits: true,
        deletions: true,
        reactionsGiven: true,
        reactionsReceived: true,
        commands: true,
        voiceSeconds: true,
        streamSeconds: true,
        cameraSeconds: true,
        onlineSeconds: true,
      },
    });
    return Object.fromEntries(Object.entries(_sum).map(([name, sum]) => [name, sum ?? 0])) as {
      [K in keyof typeof _sum]: number;
    };
  }

  /** Games by observed playtime, for one member or for the whole server. */
  async topGames(guildId: string, period: Period, limit: number, userId?: string) {
    const rows = await this.db.dailyGameStat.groupBy({
      by: ['game'],
      where: { guildId, ...(userId && { userId }), day: { gte: this.firstDay(guildId, period) } },
      _sum: { seconds: true },
      orderBy: { _sum: { seconds: 'desc' } },
      take: limit,
    });
    return rows.map(({ game, _sum }) => ({ game, seconds: _sum.seconds ?? 0 }));
  }

  /** Watch history is not tied to a server, so it is shown only where the person is a member. */
  private async isMember(guildId: string, userId: string): Promise<boolean> {
    return (await this.db.member.count({ where: { guildId, userId, leftAt: null } })) > 0;
  }

  /** Null for people who are not in the server or did not link a Jellyfin account. */
  async watchSeconds(guildId: string, userId: string, period: Period): Promise<number | null> {
    const linked = await this.db.jellyfinLink.findUnique({ where: { userId }, select: { userId: true } });
    if (!linked || !(await this.isMember(guildId, userId))) return null;
    const { _sum } = await this.db.jellyfinPlay.aggregate({
      where: { userId, playedAt: { gte: this.startsAt(guildId, period) } },
      _sum: { seconds: true },
    });
    return _sum.seconds ?? 0;
  }

  /** Everything about one member in one calendar year of the server's time zone. */
  async year(guildId: string, userId: string, year: number) {
    const { timezone } = this.settings.get(guildId);
    const day = { gte: new Date(`${year}-01-01T00:00:00Z`), lt: new Date(`${year + 1}-01-01T00:00:00Z`) };
    const from = new Date(startOfDay(`${year}-01-01`, timezone));
    const to = new Date(startOfDay(`${year + 1}-01-01`, timezone));
    const active = { guildId, userId, day, OR: [{ messages: { gt: 0 } }, { voiceSeconds: { gt: 0 } }] };
    // Matches nobody when the person is not in this server.
    const watcher = (await this.isMember(guildId, userId)) ? userId : '';
    const [totals, busiest, games, watched, watchTime, coverage] = await Promise.all([
      this.db.dailyUserStat.aggregate({
        where: active,
        _sum: { messages: true, voiceSeconds: true },
        _count: true,
      }),
      this.db.dailyUserStat.findFirst({
        where: { guildId, userId, day, messages: { gt: 0 } },
        orderBy: [{ messages: 'desc' }, { day: 'asc' }],
      }),
      this.db.dailyGameStat.groupBy({
        by: ['game'],
        where: { guildId, userId, day, seconds: { gt: 0 } },
        _sum: { seconds: true },
        orderBy: { _sum: { seconds: 'desc' } },
        take: 5,
      }),
      // Episodes count towards their series.
      this.db.$queryRaw<Array<{ name: string; seconds: number }>>`
        SELECT COALESCE(series, title) AS name, SUM(seconds)::float8 AS seconds FROM jellyfin_plays
        WHERE user_id = ${watcher} AND played_at >= ${from} AND played_at < ${to}
        GROUP BY 1 HAVING SUM(seconds) > 0 ORDER BY 2 DESC, 1 LIMIT 5`,
      this.db.jellyfinPlay.aggregate({
        where: { userId: watcher, playedAt: { gte: from, lt: to } },
        _sum: { seconds: true },
      }),
      this.coverageBetween(guildId, from, to),
    ]);
    return {
      totals: {
        messages: totals._sum.messages ?? 0,
        voiceSeconds: totals._sum.voiceSeconds ?? 0,
        activeDays: totals._count,
      },
      busiest: busiest && { day: busiest.day.toISOString().slice(0, 10), messages: busiest.messages },
      games: games.map(({ game, _sum }) => ({ name: game, seconds: _sum.seconds ?? 0 })),
      watched,
      watchedSeconds: watchTime._sum.seconds ?? 0,
      coverage,
    };
  }

  async topChannels(guildId: string, period: Period, limit: number) {
    const rows = await this.db.dailyChannelStat.groupBy({
      by: ['channelId'],
      where: { guildId, messages: { gt: 0 }, day: { gte: this.firstDay(guildId, period) } },
      _sum: { messages: true },
      orderBy: { _sum: { messages: 'desc' } },
      take: limit,
    });
    return rows.map(({ channelId, _sum }) => ({ channelId, messages: _sum.messages ?? 0 }));
  }

  /** Days in a row with a message or at least a minute in voice. A streak lasts until a day is missed. */
  async streak(guildId: string, userId: string): Promise<{ current: number; longest: number }> {
    const [row] = await this.db.$queryRaw<Array<{ current: number; longest: number }>>`
      ${this.streakQuery(guildId, userId)}
      SELECT current, longest FROM streaks`;
    return row ?? { current: 0, longest: 0 };
  }

  /** Ranked members. */
  async leaderboard(guildId: string, metric: Metric, period: Period, offset: number, limit: number) {
    const from = this.firstDay(guildId, period);
    const ranking = (() => {
      switch (metric) {
        case 'messages':
          return this.sumQuery(guildId, from, Prisma.sql`messages`);
        case 'voice':
          return this.sumQuery(guildId, from, Prisma.sql`voice_seconds`);
        case 'online':
          return this.sumQuery(guildId, from, Prisma.sql`online_seconds`);
        case 'reactions':
          return this.sumQuery(guildId, from, Prisma.sql`reactions_given`);
        case 'games':
          return Prisma.sql`WITH ranking AS (
            SELECT user_id, SUM(seconds)::float8 AS value FROM daily_game_stats
            WHERE guild_id = ${guildId} AND day >= ${from}::date GROUP BY user_id)`;
        case 'watching':
          return Prisma.sql`WITH ranking AS (
            SELECT p.user_id, SUM(p.seconds)::float8 AS value FROM jellyfin_plays p
            JOIN members m ON m.user_id = p.user_id AND m.guild_id = ${guildId} AND m.left_at IS NULL
            WHERE p.played_at >= ${this.startsAt(guildId, period)} GROUP BY p.user_id)`;
        case 'streak':
          return Prisma.sql`${this.streakQuery(guildId)}, ranking AS (
            SELECT user_id, current::float8 AS value FROM streaks)`;
        case 'tenure':
          return Prisma.sql`WITH ranking AS (
            SELECT user_id, EXTRACT(EPOCH FROM now() - joined_at)::float8 AS value FROM members
            WHERE guild_id = ${guildId} AND left_at IS NULL AND joined_at IS NOT NULL AND NOT is_bot)`;
      }
    })();
    const rows = await this.db.$queryRaw<Array<{ userId: string; value: number; total: number }>>`
      ${ranking}
      SELECT user_id AS "userId", value, (COUNT(*) OVER ())::int AS total FROM ranking
      WHERE value > 0
      ORDER BY value DESC, user_id LIMIT ${limit} OFFSET ${offset}`;
    return { rows, total: rows[0]?.total ?? 0 };
  }

  /** Server-wide totals per day, or per month for all time. Quiet days are included as zeros. */
  async trends(guildId: string, period: Period) {
    const { timezone } = this.settings.get(guildId);
    const bucket = period === 'all' ? 'month' : 'day';
    const { observingSince } = await this.db.guild.findUniqueOrThrow({
      where: { id: guildId },
      select: { observingSince: true },
    });
    const since = dayKey(observingSince.getTime(), timezone);
    const start = this.firstDay(guildId, period).toISOString().slice(0, 10);
    // Days before the bot arrived were not observed, so they are absent instead of zero.
    const from = start < since ? since : start;
    const today = dayKey(Date.now(), timezone);
    return this.db.$queryRaw<
      Array<{
        bucket: string;
        messages: number;
        voiceSeconds: number;
        activeMembers: number;
        joins: number;
        leaves: number;
      }>
    >`
      WITH buckets AS (
        SELECT generate_series(date_trunc(${bucket}, ${from}::date), ${today}::date, ('1 ' || ${bucket})::interval)::date AS bucket
      ), activity AS (
        SELECT date_trunc(${bucket}, day)::date AS bucket, SUM(messages)::int AS messages,
               SUM(voice_seconds)::float8 AS voice,
               (COUNT(DISTINCT user_id) FILTER (WHERE messages > 0 OR voice_seconds > 0))::int AS active
        FROM daily_user_stats WHERE guild_id = ${guildId} AND day >= ${from}::date GROUP BY 1
      ), movement AS (
        SELECT date_trunc(${bucket}, occurred_at AT TIME ZONE ${timezone})::date AS bucket,
               (COUNT(*) FILTER (WHERE type = 'member.join'))::int AS joins,
               (COUNT(*) FILTER (WHERE type = 'member.leave'))::int AS leaves
        FROM event_log
        WHERE guild_id = ${guildId} AND type IN ('member.join', 'member.leave')
          AND occurred_at >= ${from}::date - 1 GROUP BY 1
      )
      SELECT to_char(b.bucket, 'YYYY-MM-DD') AS bucket, COALESCE(a.messages, 0) AS messages,
             COALESCE(a.voice, 0) AS "voiceSeconds", COALESCE(a.active, 0) AS "activeMembers",
             COALESCE(m.joins, 0) AS joins, COALESCE(m.leaves, 0) AS leaves
      FROM buckets b LEFT JOIN activity a USING (bucket) LEFT JOIN movement m USING (bucket)
      ORDER BY b.bucket`;
  }

  private sumQuery(guildId: string, from: Date, column: Prisma.Sql): Prisma.Sql {
    return Prisma.sql`WITH ranking AS (
      SELECT user_id, SUM(${column})::float8 AS value FROM daily_user_stats
      WHERE guild_id = ${guildId} AND day >= ${from}::date GROUP BY user_id)`;
  }

  /** Numbers each member's active days. Days in a row minus their number give the same date, which is one run. */
  private streakQuery(guildId: string, userId?: string): Prisma.Sql {
    const today = dayKey(Date.now(), this.settings.get(guildId).timezone);
    return Prisma.sql`WITH runs AS (
      SELECT user_id, day, day - (ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY day))::int AS run
      FROM daily_user_stats
      WHERE guild_id = ${guildId} AND (messages > 0 OR voice_seconds >= 60)
        ${userId ? Prisma.sql`AND user_id = ${userId}` : Prisma.empty}
    ), lengths AS (
      SELECT user_id, COUNT(*)::int AS length, MAX(day) AS last FROM runs GROUP BY user_id, run
    ), streaks AS (
      SELECT user_id, MAX(length) AS longest,
             COALESCE(MAX(length) FILTER (WHERE last >= ${today}::date - 1), 0) AS current
      FROM lengths GROUP BY user_id
    )`;
  }
}
