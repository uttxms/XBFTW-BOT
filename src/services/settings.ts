import type { Guild } from 'discord.js';
import { defaultSettings, guildSettings, type GuildSettings } from '../config/settings.js';
import { withRetry, type Database } from '../core/database.js';
import { UserError } from '../core/errors.js';
import type { Logger } from '../core/logger.js';

type Listener = (guildId: string, actorId: string, summary: string) => void;

/** Per-server settings, kept in memory so that event handling never waits for the database. */
export class SettingsService {
  private readonly cache = new Map<string, GuildSettings>();
  private readonly updates = new Map<string, Promise<unknown>>();
  private listener: Listener = () => undefined;

  constructor(
    private readonly db: Database,
    private readonly logger: Logger,
  ) {}

  onChange(listener: Listener): void {
    this.listener = listener;
  }

  /** Loads servers seen before, so that nothing is missed while the bot connects. */
  async loadKnown(): Promise<void> {
    for (const row of await withRetry(() => this.db.guild.findMany())) this.remember(row);
  }

  /** Creates or refreshes a server's row. */
  async load(guild: Pick<Guild, 'id' | 'name'>): Promise<void> {
    const row = await withRetry(() =>
      this.db.guild.upsert({
        where: { id: guild.id },
        create: { id: guild.id, name: guild.name },
        update: { name: guild.name },
      }),
    );
    if (!this.isLoaded(guild.id)) this.remember(row);
  }

  private remember(row: { id: string; settings: unknown }): void {
    const parsed = guildSettings.safeParse(row.settings);
    if (!parsed.success) {
      this.logger.error({ guildId: row.id, issues: parsed.error.issues }, 'Stored settings are invalid');
      throw new Error(`Stored settings for server ${row.id} are invalid`);
    }
    this.cache.set(row.id, parsed.data);
  }

  isLoaded(guildId: string): boolean {
    return this.cache.has(guildId);
  }

  get(guildId: string): GuildSettings {
    return this.cache.get(guildId) ?? defaultSettings();
  }

  /** Applies a change to a copy, validates the result, stores it, and records who did it. */
  async update(
    guildId: string,
    actorId: string,
    summary: string,
    change: (draft: GuildSettings) => void,
  ): Promise<GuildSettings> {
    // One change at a time per server, so two admins cannot overwrite each other.
    const previous = this.updates.get(guildId) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        const draft = structuredClone(this.get(guildId));
        change(draft);
        const parsed = guildSettings.safeParse(draft);
        if (!parsed.success) {
          const issue = parsed.error.issues[0];
          throw new UserError(`\`${issue?.path.join('.')}\` ${issue?.message ?? 'is not valid'}.`);
        }
        await withRetry(() =>
          this.db.guild.update({ where: { id: guildId }, data: { settings: parsed.data } }),
        );
        this.cache.set(guildId, parsed.data);
        this.listener(guildId, actorId, summary);
        return parsed.data;
      });
    this.updates.set(guildId, next);
    return next;
  }
}
