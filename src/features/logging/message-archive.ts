import type { Attachment, Message } from 'discord.js';
import { cleanText, type Database, type Transaction } from '../../core/database.js';
import type { ErrorReporter } from '../../core/errors.js';
import { dayKey } from '../../core/time.js';
import { WriteBuffer } from '../../core/write-buffer.js';
import type { ContentState } from '../../generated/prisma/enums.js';
import type { BotEvent, JsonObject } from '../../pipeline/events.js';
import type { PipelineHandler } from '../../pipeline/pipeline.js';
import type { PrivacyPolicy } from '../../services/privacy-policy.js';
import type { SettingsService } from '../../services/settings.js';
import { incrementStats, type StatDelta } from '../analytics/stats-repository.js';

interface CreateWrite {
  kind: 'create';
  row: {
    id: string;
    guildId: string;
    channelId: string;
    authorId: string;
    isBot: boolean;
    content: string | null;
    contentState: ContentState;
    attachments: JsonObject[];
    replyToId: string | null;
    recovered: boolean;
    createdAt: Date;
    editedAt: Date | null;
  };
}
interface EditWrite {
  kind: 'edit';
  id: string;
  guildId: string;
  channelId: string;
  authorId: string;
  isBot: boolean;
  editedAt: Date;
  content: string | null;
  attachments: JsonObject[];
}
interface DeleteWrite {
  kind: 'delete';
  guildId: string;
  ids: string[];
  deletedAt: Date;
}
type MessageWrite = CreateWrite | EditWrite | DeleteWrite;

/**
 * Stores messages, their edits and their deletions, and counts them.
 *
 * Counts are derived from rows that were actually inserted or changed, in the same transaction. A message
 * that arrives twice, live and again during recovery, is therefore counted once.
 */
export class MessageArchive implements PipelineHandler {
  readonly name = 'message-archive';
  readonly role = 'recorder';
  readonly buffer: WriteBuffer<MessageWrite>;

  constructor(
    db: Database,
    private readonly settings: SettingsService,
    private readonly policy: PrivacyPolicy,
    errors: ErrorReporter,
  ) {
    this.buffer = new WriteBuffer<MessageWrite>({
      name: 'messages',
      write: (items) => db.$transaction((tx) => this.write(tx, items), { timeout: 30_000 }),
      onDrop: (count, error) =>
        errors.report('buffer:messages', new Error(`${count} message writes lost`, { cause: error })),
    });
  }

  handle(event: BotEvent): void {
    switch (event.type) {
      case 'message.create':
        this.buffer.add(this.toCreate(event.live.message, event.live.recovered));
        break;
      case 'message.edit': {
        const { after } = event.live;
        this.buffer.add({
          kind: 'edit',
          id: after.id,
          guildId: after.guildId,
          channelId: after.channelId,
          authorId: after.author.id,
          isBot: after.author.bot,
          editedAt: event.occurredAt,
          content: this.contentOf(after),
          attachments: [...after.attachments.values()].map(describeAttachment),
        });
        break;
      }
      case 'message.delete':
      case 'message.bulk_delete':
        this.buffer.add({
          kind: 'delete',
          guildId: event.guildId,
          ids: event.live.messages.map((message) => message.id),
          deletedAt: event.occurredAt,
        });
        break;
      default:
    }
  }

  private toCreate(message: Message<true>, recovered: boolean): CreateWrite {
    const content = this.contentOf(message);
    return {
      kind: 'create',
      row: {
        id: message.id,
        guildId: message.guildId,
        channelId: message.channelId,
        authorId: message.author.id,
        isBot: message.author.bot,
        content,
        contentState: content === null ? 'EXCLUDED' : 'STORED',
        attachments: [...message.attachments.values()].map(describeAttachment),
        replyToId: message.reference?.messageId ?? null,
        recovered,
        createdAt: message.createdAt,
        editedAt: message.editedAt,
      },
    };
  }

  private contentOf(message: Message<true>): string | null {
    return this.policy.mayStoreContent(message.guildId, channelChain(message.channel))
      ? cleanText(message.content)
      : null;
  }

  private async write(tx: Transaction, items: MessageWrite[]): Promise<void> {
    const deltas: StatDelta[] = [];
    const dayOf = (guildId: string, at: Date) => dayKey(at.getTime(), this.settings.get(guildId).timezone);

    // An edit or deletion always arrives after its message, so creations can go first.
    const inserted = await tx.message.createManyAndReturn({
      data: items.flatMap((item) => (item.kind === 'create' ? [item.row] : [])),
      skipDuplicates: true,
    });
    for (const row of inserted) {
      const day = dayOf(row.guildId, row.createdAt);
      deltas.push({ kind: 'channel', guildId: row.guildId, channelId: row.channelId, day, messages: 1 });
      if (row.isBot) continue;
      deltas.push({
        kind: 'user',
        guildId: row.guildId,
        userId: row.authorId,
        day,
        messages: 1,
        replies: row.replyToId ? 1 : 0,
        attachments: Array.isArray(row.attachments) ? row.attachments.length : 0,
      });
    }

    for (const item of items) {
      if (item.kind === 'edit') {
        const { id, guildId, channelId, authorId, editedAt } = item;
        const current = await tx.message.findUnique({ where: { id } });
        const revision = await tx.messageRevision.createMany({
          data: [
            { messageId: id, editedAt, guildId, channelId, authorId, previous: current?.content ?? null },
          ],
          skipDuplicates: true,
        });
        if (revision.count === 0) continue;
        await tx.message.updateMany({
          where: { id, OR: [{ editedAt: null }, { editedAt: { lt: editedAt } }] },
          data: {
            content: item.content,
            contentState: item.content === null ? 'EXCLUDED' : 'STORED',
            attachments: item.attachments,
            editedAt,
          },
        });
        if (!item.isBot) {
          deltas.push({ kind: 'user', guildId, userId: authorId, day: dayOf(guildId, editedAt), edits: 1 });
        }
      } else if (item.kind === 'delete') {
        const deleted = await tx.message.updateManyAndReturn({
          where: { id: { in: item.ids }, guildId: item.guildId, deletedAt: null },
          data: { deletedAt: item.deletedAt },
          select: { authorId: true, isBot: true },
        });
        const day = dayOf(item.guildId, item.deletedAt);
        for (const { authorId, isBot } of deleted) {
          if (!isBot) {
            deltas.push({ kind: 'user', guildId: item.guildId, userId: authorId, day, deletions: 1 });
          }
        }
      }
    }
    await incrementStats(tx, deltas);
  }
}

/** A channel, its parent, and the category above that. */
export function channelChain(channel: Message<true>['channel']): Array<string | null> {
  return [channel.id, channel.parentId, channel.isThread() ? (channel.parent?.parentId ?? null) : null];
}

/** Attachment details without the file. Discord's links expire, so the link alone would soon be useless. */
function describeAttachment(attachment: Attachment): JsonObject {
  return {
    id: attachment.id,
    name: cleanText(attachment.name),
    size: attachment.size,
    contentType: attachment.contentType,
  };
}
