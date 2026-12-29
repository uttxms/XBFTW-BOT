import type { Client, EmbedBuilder } from 'discord.js';
import { QUIET_CATEGORIES } from '../../config/settings.js';
import type { Logger } from '../../core/logger.js';
import { COLORS, embed, truncate, type Tone } from '../../core/ui.js';
import { eventInfo, type BotEvent, type JsonValue } from '../../pipeline/events.js';
import { categoryOf, type PipelineHandler } from '../../pipeline/pipeline.js';
import type { PrivacyPolicy } from '../../services/privacy-policy.js';
import type { SettingsService } from '../../services/settings.js';
import { channelChain } from './message-archive.js';

const FLUSH_MS = 2_500;
const EMBEDS_PER_MESSAGE = 10;
/** Discord's limit for all embeds in one message is 6000 characters. */
const CHARACTERS_PER_MESSAGE = 5_500;
const MAX_QUEUED_PER_CHANNEL = 500;

/** Posts events to the log channels a server chose, grouped to stay well inside rate limits. */
export class LogPublisher implements PipelineHandler {
  readonly name = 'log-publisher';
  readonly role = 'recorder';
  private readonly queues = new Map<string, EmbedBuilder[]>();
  private readonly skipped = new Map<string, number>();
  private timer: NodeJS.Timeout | undefined;
  private sending: Promise<void> | undefined;

  constructor(
    private readonly client: Client,
    private readonly settings: SettingsService,
    private readonly policy: PrivacyPolicy,
    private readonly logger: Logger,
  ) {}

  handle(event: BotEvent): void {
    const channelId = this.channelFor(event);
    if (!channelId) return;
    const queue = this.queues.get(channelId) ?? [];
    this.queues.set(channelId, queue);
    if (queue.length >= MAX_QUEUED_PER_CHANNEL) {
      this.skipped.set(channelId, (this.skipped.get(channelId) ?? 0) + 1);
      return;
    }
    queue.push(this.render(event));
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, FLUSH_MS);
  }

  flush(): Promise<void> {
    this.sending ??= this.sendAll().finally(() => {
      this.sending = undefined;
    });
    return this.sending;
  }

  private channelFor(event: BotEvent): string | null {
    // New messages are visible in their own channel already.
    if (event.type === 'message.create') return null;
    const category = categoryOf(event);
    const { logging } = this.settings.get(event.guildId);
    const own = logging.channels[category];
    if (own) return own;
    if (QUIET_CATEGORIES.has(category)) return null;
    if (eventInfo(event.type).audited && this.seesAuditLog(event.guildId)) return null;
    return logging.defaultChannelId;
  }

  private seesAuditLog(guildId: string): boolean {
    const me = this.client.guilds.cache.get(guildId)?.members.me;
    return (
      (me?.permissions.has('ViewAuditLog') ?? false) &&
      !this.settings.get(guildId).logging.disabledCategories.includes('audit')
    );
  }

  private render(event: BotEvent): EmbedBuilder {
    const lines: string[] = [];
    if (event.userId) lines.push(`**Member:** <@${event.userId}> (\`${event.userId}\`)`);
    if (event.actorId && event.actorId !== event.userId) lines.push(`**By:** <@${event.actorId}>`);
    if (event.channelId) lines.push(`**Channel:** <#${event.channelId}>`);
    for (const [name, value] of Object.entries(event.data)) {
      if (value !== null && value !== '') lines.push(`**${sentence(name)}:** ${truncate(show(value), 500)}`);
    }
    lines.push(...this.contentLines(event));
    return embed('neutral', eventInfo(event.type).label, truncate(lines.join('\n'), 2500))
      .setColor(COLORS[toneOf(event)])
      .setTimestamp(event.occurredAt);
  }

  private contentLines(event: BotEvent): string[] {
    if (!this.settings.get(event.guildId).logging.showContentInChannel) return [];
    if (event.type !== 'message.edit' && event.type !== 'message.delete') return [];

    const message = event.type === 'message.edit' ? event.live.after : event.live.messages[0];
    if (!message || !this.policy.mayStoreContent(event.guildId, channelChain(message.channel))) return [];
    const quote = (text: string | null) =>
      text === null ? '*not observed*' : text ? truncate(text, 900) : '*no text*';
    return event.type === 'message.edit'
      ? [`**Before:** ${quote(event.live.before.content)}`, `**After:** ${quote(event.live.after.content)}`]
      : [`**Content:** ${quote(message.content)}`];
  }

  private async sendAll(): Promise<void> {
    for (const [channelId, queue] of this.queues) {
      while (queue.length > 0) {
        const embeds = takeBatch(queue);
        try {
          const channel = await this.client.channels.fetch(channelId);
          if (!channel?.isSendable()) throw new Error('The log channel cannot be written to');
          await channel.send({ embeds });
        } catch (err) {
          // The events are stored in the database, so losing the post loses no data.
          this.logger.warn({ err, channelId }, 'Could not post to a log channel');
          queue.length = 0;
        }
      }
      this.queues.delete(channelId);
      const skipped = this.skipped.get(channelId);
      if (skipped) {
        this.skipped.delete(channelId);
        this.logger.warn({ channelId, skipped }, 'Too many events to post. They were stored only');
      }
    }
  }
}

function takeBatch(queue: EmbedBuilder[]): EmbedBuilder[] {
  const batch: EmbedBuilder[] = [];
  let characters = 0;
  while (queue[0] && batch.length < EMBEDS_PER_MESSAGE) {
    const { title = '', description = '' } = queue[0].data;
    const size = (title?.length ?? 0) + (description?.length ?? 0);
    if (batch.length > 0 && characters + size > CHARACTERS_PER_MESSAGE) break;
    characters += size;
    batch.push(queue.shift()!);
  }
  return batch;
}

function toneOf(event: BotEvent): Tone {
  if (categoryOf(event) === 'moderation') return 'danger';
  if (/\.(delete|bulk_delete|leave|ban|clear)$/.test(event.type)) return 'danger';
  if (/\.(create|join|add|unban|complete)$/.test(event.type)) return 'success';
  return /\.(edit|update|permissions|roles|timeout)$/.test(event.type) ? 'warning' : 'info';
}

/** `accountAgeDays` becomes `Account age days`. */
export function sentence(name: string): string {
  const words = name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replaceAll('_', ' ')
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Readable text for stored event details. */
export function show(value: JsonValue): string {
  if (value === null) return 'none';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (Array.isArray(value)) return value.map(show).join(', ') || 'none';
  if (typeof value !== 'object') return String(value);
  if ('from' in value || 'to' in value) return `${show(value.from ?? null)} → ${show(value.to ?? null)}`;
  return Object.entries(value)
    .map(([key, inner]) => `${sentence(key)}: ${show(inner)}`)
    .join('; ');
}
