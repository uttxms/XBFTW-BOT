import type { Prisma } from '../../core/database.js';
import { cleanText, type Database } from '../../core/database.js';
import type { ErrorReporter } from '../../core/errors.js';
import { WriteBuffer } from '../../core/write-buffer.js';
import type { BotEvent, JsonObject } from '../../pipeline/events.js';
import { categoryOf, type PipelineHandler } from '../../pipeline/pipeline.js';

/** Stores every event except new messages, which the message archive stores in full. */
export class EventLog implements PipelineHandler {
  readonly name = 'event-log';
  readonly role = 'recorder';
  readonly buffer: WriteBuffer<Prisma.EventLogCreateManyInput>;

  constructor(db: Database, errors: ErrorReporter) {
    this.buffer = new WriteBuffer({
      name: 'events',
      write: async (rows) => {
        await db.eventLog.createMany({ data: rows, skipDuplicates: true });
      },
      onDrop: (count, error) =>
        errors.report('buffer:events', new Error(`${count} event writes lost`, { cause: error })),
    });
  }

  handle(event: BotEvent): void {
    if (event.type === 'message.create') return;
    this.buffer.add({
      guildId: event.guildId,
      key: event.key,
      category: categoryOf(event),
      type: event.type,
      userId: event.userId,
      actorId: event.actorId,
      channelId: event.channelId,
      data: cleanJson(event.data),
      occurredAt: event.occurredAt,
    });
  }
}

function cleanJson(data: JsonObject): JsonObject {
  return JSON.parse(
    JSON.stringify(data, (_key, value: unknown) => (typeof value === 'string' ? cleanText(value) : value)),
  ) as JsonObject;
}
