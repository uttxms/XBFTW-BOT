import type { CollectionPolicy } from '../pipeline/pipeline.js';
import { eventInfo, type BotEvent } from '../pipeline/events.js';
import type { SettingsService } from './settings.js';
import type { LogCategory } from '../config/settings.js';

/** Decides what may be recorded: authorized servers, enabled categories and channels. */
export class PrivacyPolicy implements CollectionPolicy {
  constructor(
    private readonly authorizedGuildIds: ReadonlySet<string>,
    private readonly settings: SettingsService,
  ) {}

  isAuthorized(guildId: string): boolean {
    return this.authorizedGuildIds.has(guildId);
  }

  get guildIds(): Iterable<string> {
    return this.authorizedGuildIds;
  }

  isEnabled(guildId: string, category: LogCategory): boolean {
    return !this.settings.get(guildId).logging.disabledCategories.includes(category);
  }

  /** Until its settings are known, nothing is recorded for a server. */
  mayRecordCategory(guildId: string, category: LogCategory): boolean {
    return this.settings.isLoaded(guildId) && this.isEnabled(guildId, category);
  }

  mayRecord(event: BotEvent): boolean {
    return this.mayRecordCategory(event.guildId, eventInfo(event.type).category);
  }

  /** Content is not stored in excluded channels, or in threads and categories that contain them. */
  mayStoreContent(guildId: string, channelIds: Array<string | null | undefined>): boolean {
    const { storeContent, contentExclusions } = this.settings.get(guildId).logging;
    return storeContent && !channelIds.some((id) => id && contentExclusions.includes(id));
  }
}
