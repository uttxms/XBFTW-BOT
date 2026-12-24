import { randomUUID } from 'node:crypto';
import type { ErrorReporter } from '../core/errors.js';
import { eventInfo, type BotEvent, type EventInput } from './events.js';

export interface PipelineHandler {
  name: string;
  /**
   * `recorders` store or publish what happened, so they skip categories a server turned off and members
   * who opted out. `actors` protect or greet people, and see every event.
   */
  role: 'recorder' | 'actor';
  handle(event: BotEvent): Promise<void> | void;
}

export interface CollectionPolicy {
  isAuthorized(guildId: string): boolean;
  mayRecord(event: BotEvent): boolean;
}

const REMEMBERED_KEYS = 10_000;

/** The only way events enter the bot. Each event is handled once by every handler, independently. */
export class EventPipeline {
  private readonly handlers: PipelineHandler[] = [];
  private readonly seen = new Set<string>();
  private readonly active = new Set<Promise<void>>();

  constructor(
    private readonly policy: CollectionPolicy,
    private readonly errors: ErrorReporter,
  ) {}

  register(...handlers: PipelineHandler[]): void {
    this.handlers.push(...handlers);
  }

  publish(input: EventInput): void {
    if (!this.policy.isAuthorized(input.guildId)) return;
    const key = `${input.type}:${input.id ?? randomUUID()}`;
    if (input.id && !this.remember(`${input.guildId}:${key}`)) return;

    const event = {
      occurredAt: new Date(),
      userId: null,
      actorId: null,
      channelId: null,
      data: {},
      live: undefined,
      ...input,
      key,
    } as BotEvent;

    const mayRecord = this.policy.mayRecord(event);
    for (const handler of this.handlers) {
      if (handler.role === 'recorder' && !mayRecord) continue;
      // Each handler starts synchronously, so buffered writes keep the order in which events arrived.
      const run = (async () => handler.handle(event))()
        .catch((error: unknown) =>
          this.errors.report(`pipeline:${handler.name}:${event.type}`, error, event.guildId),
        )
        .finally(() => this.active.delete(run));
      this.active.add(run);
    }
  }

  /** Waits for handlers that are still working. */
  async settle(): Promise<void> {
    while (this.active.size > 0) await Promise.all(this.active);
  }

  private remember(key: string): boolean {
    if (this.seen.has(key)) return false;
    this.seen.add(key);
    if (this.seen.size > REMEMBERED_KEYS) {
      for (const oldest of this.seen) {
        this.seen.delete(oldest);
        break;
      }
    }
    return true;
  }
}

export const categoryOf = (event: BotEvent) => eventInfo(event.type).category;
