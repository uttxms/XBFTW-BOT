import { escapeMarkdown, type Client } from 'discord.js';
import type { Database } from '../../core/database.js';
import { UserError } from '../../core/errors.js';
import type { Logger } from '../../core/logger.js';
import { DAY_MS } from '../../core/time.js';
import { embed } from '../../core/ui.js';
import type { Integrations } from '../../services/integrations/index.js';
import type { Media } from '../../services/integrations/jellyfin.js';
import type { Play } from '../../services/integrations/jellystat.js';
import type { PrivacyPolicy } from '../../services/privacy-policy.js';
import type { SettingsService } from '../../services/settings.js';

/** Jellystat adds to a recent entry when someone continues watching, so recent days are read again. */
const REREAD_MS = 2 * DAY_MS;
/** Quick Connect codes expire in Jellyfin after about ten minutes. */
const CODE_VALID_MS = 10 * 60_000;
/** Older items that show up late, for example after another was deleted, are not news. */
const NEWS_MS = 7 * DAY_MS;
/** Gives Jellyfin time to find the title of a new file, and groups episodes that arrive together. */
const SETTLE_MS = 5 * 60_000;
const NEWEST = 200;
const LINES_PER_POST = 15;

const deviceId = (userId: string): string => `discord-${userId}`;

export class JellyfinService {
  private readonly pending = new Map<string, { secret: string; expiresAt: number }>();

  constructor(
    private readonly client: Client,
    private readonly db: Database,
    private readonly integrations: Pick<Integrations, 'jellyfin' | 'jellystat'>,
    private readonly settings: SettingsService,
    private readonly policy: PrivacyPolicy,
    private readonly logger: Logger,
  ) {}

  get api() {
    const { jellyfin } = this.integrations;
    if (!jellyfin) throw new UserError('Jellyfin is not set up. The bot owner has to add `JELLYFIN_URL`.');
    return jellyfin;
  }

  /** Returns the code to enter in Jellyfin. */
  async startLink(userId: string): Promise<string> {
    const { secret, code } = await this.api.startQuickConnect(deviceId(userId));
    this.pending.set(userId, { secret, expiresAt: Date.now() + CODE_VALID_MS });
    return code;
  }

  /** Returns the name of the linked account, or null when the code was not entered yet. */
  async finishLink(userId: string): Promise<string | null> {
    const pending = this.pending.get(userId);
    if (!pending || pending.expiresAt < Date.now()) {
      this.pending.delete(userId);
      throw new UserError('That code is no longer valid. Use `/jellyfin link` to get a new one.');
    }
    const account = await this.api.finishQuickConnect(deviceId(userId), pending.secret);
    if (!account) return null;
    this.pending.delete(userId);
    // Whoever signed in owns the account, so an older link to it ends here.
    await this.db.$transaction([
      this.db.jellyfinLink.deleteMany({ where: { OR: [{ userId }, { jellyfinId: account.jellyfinId }] } }),
      this.db.jellyfinLink.create({ data: { userId, ...account } }),
    ]);
    // The history also arrives with the next regular run, so a failure here is no reason to complain.
    await this.syncUser(userId).catch((err: unknown) =>
      this.logger.warn({ err }, 'Could not read the watch history of a new link'),
    );
    return account.name;
  }

  /** Forgets the account and everything that was read about it. */
  async unlink(userId: string): Promise<boolean> {
    this.pending.delete(userId);
    const { count } = await this.db.jellyfinLink.deleteMany({ where: { userId } });
    return count > 0;
  }

  /** The members of a server behind Jellyfin accounts. */
  async membersByAccount(guildId: string, jellyfinIds: string[]): Promise<Map<string, string>> {
    const rows = await this.db.$queryRaw<Array<{ jellyfinId: string; userId: string }>>`
      SELECT l.jellyfin_id AS "jellyfinId", l.user_id AS "userId" FROM jellyfin_links l
      JOIN members m ON m.user_id = l.user_id AND m.guild_id = ${guildId} AND m.left_at IS NULL
      WHERE l.jellyfin_id = ANY(${jellyfinIds})`;
    return new Map(rows.map(({ jellyfinId, userId }) => [jellyfinId, userId]));
  }

  async syncAll(): Promise<void> {
    if (!this.integrations.jellystat) return;
    for (const { userId } of await this.db.jellyfinLink.findMany({ select: { userId: true } })) {
      await this.syncUser(userId);
    }
  }

  private async syncUser(userId: string): Promise<void> {
    const { jellystat } = this.integrations;
    const link = await this.db.jellyfinLink.findUnique({ where: { userId } });
    if (!jellystat || !link) return;
    const startedAt = new Date();
    const since = new Date(link.syncedAt ? link.syncedAt.getTime() - REREAD_MS : 0);
    for await (const plays of jellystat.plays(link.jellyfinId, since)) {
      await this.store(userId, link.jellyfinId, plays);
    }
    // Only after all pages, so a run that failed halfway is repeated from the same point.
    await this.db.jellyfinLink.updateMany({
      where: { userId, jellyfinId: link.jellyfinId },
      data: { syncedAt: startedAt },
    });
  }

  /** The join leaves out everything if the person unlinked in the meantime. */
  private async store(userId: string, jellyfinId: string, plays: Play[]): Promise<void> {
    if (plays.length === 0) return;
    const rows = plays.map(({ playedAt, ...play }) => ({ ...play, played_at: playedAt.toISOString() }));
    await this.db.$executeRaw`
      INSERT INTO jellyfin_plays (id, user_id, title, series, seconds, played_at)
      SELECT p.id, l.user_id, p.title, p.series, p.seconds, p.played_at
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
        AS p(id text, title text, series text, seconds integer, played_at timestamptz)
      JOIN jellyfin_links l ON l.user_id = ${userId} AND l.jellyfin_id = ${jellyfinId}
      ON CONFLICT (id) DO UPDATE SET seconds = EXCLUDED.seconds, played_at = EXCLUDED.played_at`;
  }

  /** Posts films and episodes that were not there before. The first run only takes note of what exists. */
  async announceArrivals(): Promise<void> {
    const { jellyfin } = this.integrations;
    if (!jellyfin) return;
    const now = Date.now();
    const newest = (await jellyfin.newest(NEWEST)).filter(
      ({ addedAt }) => !addedAt || addedAt.getTime() < now - SETTLE_MS,
    );
    const known = new Set(
      (
        await this.db.jellyfinItem.findMany({
          where: { id: { in: newest.map(({ id }) => id) } },
          select: { id: true },
        })
      ).map(({ id }) => id),
    );
    const firstRun = known.size === 0 && (await this.db.jellyfinItem.count()) === 0;
    const unknown = newest.filter(({ id }) => !known.has(id));
    // Noted before posting: after a crash, a missing post is better than the same one again and again.
    await this.db.jellyfinItem.createMany({ data: unknown.map(({ id }) => ({ id })), skipDuplicates: true });
    const news = unknown.filter(({ addedAt }) => addedAt && addedAt.getTime() > now - NEWS_MS);
    if (firstRun || news.length === 0) return;

    const lines = arrivalLines(news);
    const more = lines.length - LINES_PER_POST;
    const text = [...lines.slice(0, LINES_PER_POST), ...(more > 0 ? [`and ${more} more`] : [])].join('\n');
    for (const guild of this.client.guilds.cache.values()) {
      const channelId = this.settings.get(guild.id).jellyfin.arrivalsChannelId;
      if (!channelId || !this.policy.isAuthorized(guild.id)) continue;
      try {
        const channel = await this.client.channels.fetch(channelId);
        if (!channel?.isSendable()) throw new Error('The channel cannot be written to');
        await channel.send({ embeds: [embed('info', 'New on Jellyfin', text)] });
      } catch (err) {
        this.logger.warn({ err, guildId: guild.id, channelId }, 'Could not post new arrivals');
      }
    }
  }
}

/** `S2 E5`, as far as it is known. */
export const episodeCode = ({ season, episode }: Pick<Media, 'season' | 'episode'>): string =>
  [season !== null && `S${season}`, episode !== null && `E${episode}`].filter(Boolean).join(' ');

/** One line for each film and each series, however many episodes came. */
export function arrivalLines(news: Media[]): string[] {
  const films: string[] = [];
  const series = new Map<string, Media[]>();
  for (const item of news) {
    if (item.kind === 'Episode') {
      const name = item.series ?? 'Unknown series';
      series.set(name, [...(series.get(name) ?? []), item]);
      continue;
    }
    const title = `${escapeMarkdown(item.title)}${item.year ? ` (${item.year})` : ''}`;
    const known = item.imdbId && /^tt\d+$/.test(item.imdbId);
    films.push(`🎬 ${known ? `[${title}](https://www.imdb.com/title/${item.imdbId}/)` : `**${title}**`}`);
  }
  const shows = [...series].map(([name, episodes]) => {
    const [first] = episodes;
    const detail =
      episodes.length === 1 && first
        ? [episodeCode(first), escapeMarkdown(first.title)].filter(Boolean).join(' ')
        : `${episodes.length} episodes`;
    return `📺 **${escapeMarkdown(name)}**: ${detail}`;
  });
  return [...films, ...shows];
}
