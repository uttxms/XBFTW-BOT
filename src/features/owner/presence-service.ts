import { ActivityType, type Client } from 'discord.js';
import { withRetry, type Database } from '../../core/database.js';
import type { BotPresence, PresenceActivity, PresenceState } from '../../generated/prisma/client.js';

export type Presence = Omit<BotPresence, 'id'>;

/** Discord's limit. */
export const MAX_STATUS_LENGTH = 128;
export const NO_PRESENCE: Presence = { state: 'ONLINE', activity: 'CUSTOM', text: null };

const STATES = { ONLINE: 'online', IDLE: 'idle', DND: 'dnd' } as const satisfies Record<
  PresenceState,
  string
>;
const TYPES = {
  CUSTOM: ActivityType.Custom,
  PLAYING: ActivityType.Playing,
  WATCHING: ActivityType.Watching,
  LISTENING: ActivityType.Listening,
  COMPETING: ActivityType.Competing,
} as const satisfies Record<PresenceActivity, ActivityType>;

/** The bot's own status in Discord. A bot has one, which all servers see. */
export class PresenceService {
  private presence = NO_PRESENCE;

  constructor(
    private readonly client: Client,
    private readonly db: Database,
  ) {}

  get current(): Presence {
    return this.presence;
  }

  async load(): Promise<void> {
    const row = await withRetry(() =>
      this.db.botPresence.findUnique({ where: { id: 1 }, omit: { id: true } }),
    );
    if (row) this.presence = row;
  }

  async update(change: Partial<Presence>): Promise<Presence> {
    this.presence = await withRetry(() =>
      this.db.botPresence.upsert({
        where: { id: 1 },
        create: { ...NO_PRESENCE, ...change },
        update: change,
        omit: { id: true },
      }),
    );
    this.apply();
    return this.presence;
  }

  /** Shows the status. Needed for every new gateway session, because those start without one. */
  apply(): void {
    const { state, activity, text } = this.presence;
    const type = TYPES[activity];
    this.client.user?.setPresence({
      status: STATES[state],
      activities:
        text === null
          ? []
          : [
              type === ActivityType.Custom
                ? { type, name: 'Custom Status', state: text }
                : { type, name: text },
            ],
    });
  }
}
