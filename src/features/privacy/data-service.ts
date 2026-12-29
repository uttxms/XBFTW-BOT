import type { Database } from '../../core/database.js';
import type { Logger } from '../../core/logger.js';
import { DAY_MS } from '../../core/time.js';
import type { EventPipeline } from '../../pipeline/pipeline.js';
import type { SettingsService } from '../../services/settings.js';
import type { SessionTracker } from '../analytics/session-tracker.js';

/** Rows deleted per statement, so cleaning up a large table never blocks live writes for long. */
const CHUNK = 10_000;

/** Deletes stored data: on request, and when its retention period ends. */
export class DataService {
  constructor(
    private readonly db: Database,
    private readonly settings: SettingsService,
    private readonly pipeline: EventPipeline,
    private readonly sessions: SessionTracker,
    private readonly buffers: Array<{ flush(): Promise<boolean> }>,
    private readonly logger: Logger,
  ) {}

  /**
   * Deletes what is stored about a member's activity. Moderation cases stay, because a server needs its
   * safety record. Membership rows of current members stay as well. A Jellyfin link belongs to the person, not
   * to one server, so it ends everywhere.
   */
  async deleteMember(guildId: string, userId: string, actorId: string): Promise<number> {
    this.sessions.forget(guildId, userId);
    await this.settleWrites();
    const results = await this.db.$transaction([
      this.db.message.deleteMany({ where: { guildId, authorId: userId } }),
      this.db.messageRevision.deleteMany({ where: { guildId, authorId: userId } }),
      this.db.eventLog.deleteMany({
        where: {
          guildId,
          OR: [{ userId }, { userId: null, actorId: userId }],
          category: { notIn: ['moderation', 'audit'] },
        },
      }),
      this.db.activitySession.deleteMany({ where: { guildId, userId } }),
      this.db.dailyUserStat.deleteMany({ where: { guildId, userId } }),
      this.db.dailyGameStat.deleteMany({ where: { guildId, userId } }),
      this.db.birthday.deleteMany({ where: { guildId, userId } }),
      this.db.jellyfinPlay.deleteMany({ where: { userId } }),
      this.db.jellyfinLink.deleteMany({ where: { userId } }),
      this.db.member.deleteMany({ where: { guildId, userId, leftAt: { not: null } } }),
    ]);
    const deleted = results.reduce((sum, { count }) => sum + count, 0);
    this.record(guildId, actorId, { scope: 'member', member: `<@${userId}>`, rows: deleted });
    return deleted;
  }

  /** Erases message text and attachment details, and keeps the counts. */
  async deleteContent(
    guildId: string,
    actorId: string,
    filter: { channelId?: string; before?: Date },
  ): Promise<number> {
    await this.settleWrites();
    const erased = await this.eraseContent(guildId, filter);
    this.record(guildId, actorId, {
      scope: 'message content',
      channel: filter.channelId ? `<#${filter.channelId}>` : null,
      before: filter.before?.toISOString() ?? null,
      rows: erased,
    });
    return erased;
  }

  /** Runs every hour. */
  async applyRetention(): Promise<void> {
    const now = Date.now();
    for (const { id: guildId } of await this.db.guild.findMany({ select: { id: true } })) {
      const { contentRetentionDays, eventRetentionDays } = this.settings.get(guildId).logging;
      if (contentRetentionDays > 0) {
        const before = new Date(now - contentRetentionDays * DAY_MS);
        const erased = await this.eraseContent(guildId, { before });
        if (erased > 0) this.logger.info({ guildId, erased }, 'Message content reached its retention limit');
      }
      if (eventRetentionDays > 0) {
        const before = new Date(now - eventRetentionDays * DAY_MS);
        await this.inChunks(
          () => this.db.$executeRaw`
            DELETE FROM event_log WHERE id IN (
              SELECT id FROM event_log WHERE guild_id = ${guildId} AND occurred_at < ${before} LIMIT ${CHUNK})`,
        );
        await this.inChunks(
          () => this.db.$executeRaw`
            DELETE FROM activity_sessions WHERE id IN (
              SELECT id FROM activity_sessions
              WHERE guild_id = ${guildId} AND ended_at < ${before} LIMIT ${CHUNK})`,
        );
      }
    }
    await this.db.flushReceipt.deleteMany({ where: { createdAt: { lt: new Date(now - DAY_MS) } } });
    await this.db.errorRecord.deleteMany({ where: { occurredAt: { lt: new Date(now - 30 * DAY_MS) } } });
    await this.db.apiCacheEntry.deleteMany({ where: { expiresAt: { lt: new Date(now) } } });
  }

  private async eraseContent(
    guildId: string,
    filter: { channelId?: string; before?: Date },
  ): Promise<number> {
    const channelId = filter.channelId ?? null;
    const before = filter.before ?? null;
    const erased = await this.inChunks(
      () => this.db.$executeRaw`
        UPDATE messages SET content = NULL, attachments = '[]', content_state = 'EXPIRED'
        WHERE id IN (
          SELECT id FROM messages
          WHERE guild_id = ${guildId}
            AND content_state <> 'EXPIRED' AND (content IS NOT NULL OR attachments <> '[]')
            AND (${channelId}::text IS NULL OR channel_id = ${channelId})
            AND (${before}::timestamptz IS NULL OR created_at < ${before})
          LIMIT ${CHUNK})`,
    );
    // An edited message can be older than its last edit, so revisions follow the message where it is known.
    await this.db.$executeRaw`
      DELETE FROM message_revisions r
      WHERE r.guild_id = ${guildId}
        AND (${channelId}::text IS NULL OR r.channel_id = ${channelId})
        AND (${before}::timestamptz IS NULL OR
             COALESCE((SELECT m.created_at FROM messages m WHERE m.id = r.message_id), r.edited_at) < ${before})`;
    return erased;
  }

  /** Writes everything that is still queued, so that a deletion covers it. */
  private async settleWrites(): Promise<void> {
    await this.pipeline.settle();
    for (const buffer of this.buffers) await buffer.flush();
  }

  private async inChunks(run: () => Promise<number>): Promise<number> {
    let total = 0;
    for (;;) {
      const count = await run();
      total += count;
      if (count < CHUNK) return total;
    }
  }

  private record(guildId: string, actorId: string, data: Record<string, string | number | null>): void {
    this.pipeline.publish({ type: 'data.delete', guildId, actorId, data });
  }
}
