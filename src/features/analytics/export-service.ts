import { gzipSync } from 'node:zlib';
import { AttachmentBuilder } from 'discord.js';
import { toCsv } from '../../core/csv.js';
import type { Database } from '../../core/database.js';
import { UserError } from '../../core/errors.js';
import type { Period, StatsService } from './stats-service.js';

export const DATASETS = {
  activity: 'Daily activity per member',
  games: 'Daily playtime per member and game',
  channels: 'Daily activity per channel',
  sessions: 'Voice, online and game sessions',
  members: 'Members with join dates and onboarding',
  cases: 'Moderation cases',
  events: 'Event log',
  messages: 'Messages with stored content',
} as const;
export type Dataset = keyof typeof DATASETS;

const MAX_ROWS = 100_000;
const COMPRESS_ABOVE = 4 * 1024 * 1024;
/** Discord accepts 20 MB from bots. This leaves room for the rest of the request. */
const MAX_UPLOAD = 19 * 1024 * 1024;

type Row = Record<string, unknown>;

export class ExportService {
  constructor(
    private readonly db: Database,
    private readonly stats: StatsService,
  ) {}

  /** One server's data as a CSV file. With `userId`, only what is stored about that person. */
  async csv(guildId: string, dataset: Dataset, period: Period, userId?: string) {
    const rows = await this.rows(guildId, dataset, period, userId);
    if (rows.length === 0) return null;
    const truncated = rows.length > MAX_ROWS;
    const text = toCsv(rows.slice(0, MAX_ROWS), Object.keys(rows[0]!));
    const plain = Buffer.from(text, 'utf8');
    const compressed = plain.length > COMPRESS_ABOVE;
    const body = compressed ? gzipSync(plain) : plain;
    if (body.length > MAX_UPLOAD) {
      throw new UserError('That export is too large for Discord. Choose a shorter period.');
    }
    const file = new AttachmentBuilder(body, {
      name: `${dataset}-${period}.csv${compressed ? '.gz' : ''}`,
    });
    return { file, rows: Math.min(rows.length, MAX_ROWS), truncated };
  }

  private async rows(guildId: string, dataset: Dataset, period: Period, userId?: string): Promise<Row[]> {
    const day = { gte: this.stats.firstDay(guildId, period) };
    const since = { gte: this.stats.startsAt(guildId, period) };
    const byUser = userId ? { userId } : {};
    // One extra row shows whether the limit cut something off.
    const take = MAX_ROWS + 1;
    const withDay = <T extends { day: Date }>(rows: T[]) =>
      rows.map((row) => ({ ...row, day: row.day.toISOString().slice(0, 10) }));

    switch (dataset) {
      case 'activity':
        return withDay(
          await this.db.dailyUserStat.findMany({
            where: { guildId, day, ...byUser },
            orderBy: [{ day: 'desc' }, { userId: 'asc' }],
            take,
          }),
        );
      case 'games':
        return withDay(
          await this.db.dailyGameStat.findMany({
            where: { guildId, day, ...byUser },
            orderBy: [{ day: 'desc' }, { userId: 'asc' }],
            take,
          }),
        );
      case 'channels':
        return withDay(
          await this.db.dailyChannelStat.findMany({
            where: { guildId, day },
            orderBy: [{ day: 'desc' }, { channelId: 'asc' }],
            take,
          }),
        );
      case 'sessions':
        return this.db.activitySession.findMany({
          where: { guildId, startedAt: since, ...byUser },
          orderBy: { startedAt: 'desc' },
          take,
        });
      case 'members':
        return this.db.member.findMany({
          where: { guildId, ...byUser },
          orderBy: { joinedAt: 'asc' },
          take,
        });
      case 'cases':
        return this.db.moderationCase.findMany({
          where: {
            guildId,
            createdAt: since, // Moderator notes are private, so a member's own export leaves them out.
            ...(userId && { targetId: userId, type: { not: 'NOTE' } }),
          },
          orderBy: { number: 'desc' },
          take,
        });
      case 'events':
        return this.db.eventLog.findMany({
          where: { guildId, occurredAt: since, ...byUser },
          orderBy: { occurredAt: 'desc' },
          omit: { key: true },
          take,
        });
      case 'messages':
        return this.db.message.findMany({
          where: { guildId, createdAt: since, ...(userId && { authorId: userId }) },
          orderBy: { createdAt: 'desc' },
          take,
        });
    }
  }
}
