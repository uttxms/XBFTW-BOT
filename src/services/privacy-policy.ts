import { withRetry, type Database } from '../core/database.js';
import type { CollectionPolicy } from '../pipeline/pipeline.js';
import { eventInfo, type BotEvent } from '../pipeline/events.js';
import type { SettingsService } from './settings.js';
import type { LogCategory } from '../config/settings.js';

/** Recorded even for members who opted out, because server safety depends on it. */
const ALWAYS_RECORDED: ReadonlySet<LogCategory> = new Set(['members', 'server', 'moderation', 'audit']);

/** Decides what may be recorded: authorized servers, enabled categories, and members' opt-outs. */
export class PrivacyPolicy implements CollectionPolicy {
  private readonly optOuts = new Map<string, Set<string>>();

  constructor(
    private readonly authorizedGuildIds: ReadonlySet<string>,
    private readonly settings: SettingsService,
    private readonly db: Database,
  ) {}

  /** Runs before the bot connects, so an opt-out holds from the first event. */
  async load(): Promise<void> {
    for (const guildId of this.authorizedGuildIds) this.optOuts.set(guildId, new Set());
    for (const { guildId, userId } of await withRetry(() => this.db.privacyOptOut.findMany())) {
      this.optOuts.get(guildId)?.add(userId);
    }
  }

  isAuthorized(guildId: string): boolean {
    return this.authorizedGuildIds.has(guildId);
  }

  get guildIds(): Iterable<string> {
    return this.authorizedGuildIds;
  }

  isOptedOut(guildId: string, userId: string): boolean {
    return this.optOuts.get(guildId)?.has(userId) ?? false;
  }

  isEnabled(guildId: string, category: LogCategory): boolean {
    return !this.settings.get(guildId).logging.disabledCategories.includes(category);
  }

  /** Whether activity in a category may be recorded for a member. */
  mayRecordMember(guildId: string, userId: string, category: LogCategory): boolean {
    return (
      // Until its settings are known, nothing is recorded for a server.
      this.settings.isLoaded(guildId) &&
      this.isEnabled(guildId, category) &&
      (ALWAYS_RECORDED.has(category) || !this.isOptedOut(guildId, userId))
    );
  }

  mayRecord(event: BotEvent): boolean {
    const { category } = eventInfo(event.type);
    return this.mayRecordMember(event.guildId, event.userId ?? '', category);
  }

  /** Content is not stored in excluded channels, or in threads and categories that contain them. */
  mayStoreContent(guildId: string, channelIds: Array<string | null | undefined>): boolean {
    const { storeContent, contentExclusions } = this.settings.get(guildId).logging;
    return storeContent && !channelIds.some((id) => id && contentExclusions.includes(id));
  }

  async setOptOut(guildId: string, userId: string, optedOut: boolean): Promise<void> {
    const key = { guildId, userId };
    if (optedOut) {
      await this.db.privacyOptOut.upsert({ where: { guildId_userId: key }, create: key, update: {} });
      this.optOuts.get(guildId)?.add(userId);
    } else {
      await this.db.privacyOptOut.deleteMany({ where: key });
      this.optOuts.get(guildId)?.delete(userId);
    }
  }
}
