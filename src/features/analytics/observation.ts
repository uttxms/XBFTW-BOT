import { SnowflakeUtil, type Client, type Guild, type GuildTextBasedChannel, type Message } from 'discord.js';
import { withRetry, type Database } from '../../core/database.js';
import type { ErrorReporter } from '../../core/errors.js';
import type { Logger } from '../../core/logger.js';
import type { EventPipeline } from '../../pipeline/pipeline.js';
import type { PrivacyPolicy } from '../../services/privacy-policy.js';
import type { SettingsService } from '../../services/settings.js';
import type { ActivityRecorder } from './activity-recorder.js';
import type { MemberDirectory } from './member-directory.js';
import type { SessionTracker } from './session-tracker.js';

/** Messages fetched per channel after downtime. Anything beyond this stays part of the recorded gap. */
const RECOVERED_PER_CHANNEL = 1_000;

/**
 * Keeps the record honest about when the bot was watching. It closes sessions that were cut off, writes
 * down gaps, and after each gap recovers what Discord still offers: messages, current members, and
 * current voice and presence states.
 */
export class ObservationService {
  /** Servers whose cached state is complete and whose events are being recorded. */
  private readonly watching = new Set<string>();
  private readonly lostAt = new Map<string, Date>();

  constructor(
    private readonly client: Client,
    private readonly db: Database,
    private readonly pipeline: EventPipeline,
    private readonly settings: SettingsService,
    private readonly policy: PrivacyPolicy,
    private readonly sessions: SessionTracker,
    private readonly recorder: ActivityRecorder,
    private readonly members: MemberDirectory,
    private readonly errors: ErrorReporter,
    private readonly logger: Logger,
  ) {}

  /** Closes what the previous process left open. Runs before the bot connects. */
  async recoverFromLastRun(): Promise<void> {
    const heartbeat = await withRetry(() => this.db.heartbeat.findUnique({ where: { id: 1 } }));
    const closed = await this.db.$executeRaw`
      UPDATE activity_sessions SET ended_at = observed_until, end_reason = 'INTERRUPTED'
      WHERE ended_at IS NULL`;
    if (closed > 0) this.logger.info({ closed }, 'Closed sessions that the last shutdown interrupted');
    if (heartbeat) {
      for (const guildId of this.policy.guildIds) this.lostAt.set(guildId, heartbeat.beatAt);
    }
  }

  async beat(): Promise<void> {
    if (!this.client.isReady()) return;
    const beatAt = new Date();
    await this.db.heartbeat.upsert({ where: { id: 1 }, create: { id: 1, beatAt }, update: { beatAt } });
  }

  /** Writes session progress, and corrects sessions that no longer match what Discord reports. */
  checkpoint(): void {
    if (!this.sessions.checkpoint()) {
      this.logger.warn('The process was frozen, so open sessions were interrupted');
    }
    if (this.sessions.isPaused) return;
    for (const guildId of this.watching) {
      const guild = this.client.guilds.cache.get(guildId);
      if (guild?.available) this.recorder.observeCurrentState(guild);
    }
  }

  connectionLost(): void {
    const at = new Date(this.sessions.pause());
    for (const guildId of this.watching) if (!this.lostAt.has(guildId)) this.lostAt.set(guildId, at);
  }

  /** Discord replayed everything that was missed, so there is no gap. */
  connectionResumed(): void {
    this.sessions.resume();
    for (const guildId of this.watching) this.lostAt.delete(guildId);
  }

  /**
   * A new gateway session, which means the events in between are gone. Discord sends every server again,
   * and `startWatching` runs for each. discord.js would keep old presences, so they are cleared first.
   */
  connectionRenewed(): void {
    this.sessions.interrupt();
    this.sessions.resume();
    this.watching.clear();
    for (const guild of this.client.guilds.cache.values()) guild.presences.cache.clear();
  }

  serverUnavailable(guildId: string): void {
    this.sessions.interrupt(guildId);
    this.lostAt.set(guildId, new Date());
    this.watching.delete(guildId);
  }

  startWatching(guild: Guild): void {
    if (!this.policy.isAuthorized(guild.id)) {
      this.logger.warn({ guildId: guild.id }, 'Ignoring a server that is not in AUTHORIZED_GUILD_IDS');
      return;
    }
    this.prepare(guild).catch((error: unknown) => this.errors.report('observation', error, guild.id));
  }

  private async prepare(guild: Guild): Promise<void> {
    await this.settings.load(guild);
    this.recorder.observeCurrentState(guild);
    this.watching.add(guild.id);

    const lostAt = this.lostAt.get(guild.id);
    this.lostAt.delete(guild.id);
    if (this.policy.isEnabled(guild.id, 'members')) await this.members.synchronize(guild);
    if (!lostAt) return;

    const endedAt = new Date();
    if (endedAt.getTime() - lostAt.getTime() > 1_000) {
      await withRetry(() =>
        this.db.observationGap.create({
          data: {
            guildId: guild.id,
            startedAt: lostAt,
            endedAt,
            cause: lostAt.getTime() < Date.now() - process.uptime() * 1000 ? 'offline' : 'connection-lost',
          },
        }),
      );
    }
    if (this.policy.isEnabled(guild.id, 'messages')) await this.recoverMessages(guild, lostAt);
  }

  private async recoverMessages(guild: Guild, since: Date): Promise<void> {
    const after = SnowflakeUtil.generate({ timestamp: since }).toString();
    const threads = await guild.channels.fetchActiveThreads();
    const channels = [...guild.channels.cache.values(), ...threads.threads.values()].filter(
      (channel): channel is GuildTextBasedChannel =>
        channel.isTextBased() &&
        channel.lastMessageId !== null &&
        BigInt(channel.lastMessageId) > BigInt(after) &&
        (channel.permissionsFor(this.client.user!)?.has(['ViewChannel', 'ReadMessageHistory']) ?? false),
    );
    let recovered = 0;
    for (const channel of new Set(channels)) {
      try {
        recovered += await this.recoverChannel(channel, after);
      } catch (error) {
        this.errors.report('observation:messages', error, guild.id);
      }
    }
    this.logger.info({ guildId: guild.id, since, recovered }, 'Recovered messages sent while away');
  }

  private async recoverChannel(channel: GuildTextBasedChannel, after: string): Promise<number> {
    let cursor = after;
    let count = 0;
    while (count < RECOVERED_PER_CHANNEL) {
      const page = await channel.messages.fetch({ after: cursor, limit: 100, cache: false });
      if (page.size === 0) break;
      const ordered = [...page.values()].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
      for (const message of ordered) {
        publishMessage(this.pipeline, message, true);
        cursor = message.id;
      }
      count += page.size;
      if (page.size < 100) break;
    }
    return count;
  }
}

export function publishMessage(pipeline: EventPipeline, message: Message<true>, recovered: boolean): void {
  // The bot's own posts are its output, not activity in the server.
  if (message.author.id === message.client.user.id) return;
  pipeline.publish({
    type: 'message.create',
    id: message.id,
    guildId: message.guildId,
    userId: message.author.id,
    actorId: message.author.id,
    channelId: message.channelId,
    occurredAt: message.createdAt,
    live: { message, recovered },
  });
}
