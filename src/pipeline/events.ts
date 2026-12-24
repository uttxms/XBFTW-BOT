import type {
  GuildAuditLogsEntry,
  GuildMember,
  Message,
  PartialMessage,
  Presence,
  User,
  VoiceState,
} from 'discord.js';
import type { LogCategory } from '../config/settings.js';

interface EventInfo {
  category: LogCategory;
  label: string;
  /** The audit log reports the same change and names who did it, so only that one is posted to Discord. */
  audited?: true;
}

/** Every kind of event the bot records. */
export const EVENTS = {
  'message.create': { category: 'messages', label: 'Message sent' },
  'message.edit': { category: 'messages', label: 'Message edited' },
  'message.delete': { category: 'messages', label: 'Message deleted' },
  'message.bulk_delete': { category: 'messages', label: 'Messages bulk deleted' },
  'message.pins': { category: 'messages', label: 'Pins changed' },
  'message.poll_vote': { category: 'messages', label: 'Poll vote' },

  'reaction.add': { category: 'reactions', label: 'Reaction added' },
  'reaction.remove': { category: 'reactions', label: 'Reaction removed' },
  'reaction.clear': { category: 'reactions', label: 'Reactions cleared' },

  'voice.join': { category: 'voice', label: 'Joined voice' },
  'voice.leave': { category: 'voice', label: 'Left voice' },
  'voice.move': { category: 'voice', label: 'Moved voice channel' },
  'voice.state': { category: 'voice', label: 'Voice state changed' },
  'voice.effect': { category: 'voice', label: 'Voice effect sent' },
  'voice.channel_status': { category: 'voice', label: 'Voice channel status changed' },

  'presence.status': { category: 'presence', label: 'Status changed' },
  'presence.activity': { category: 'presence', label: 'Activity changed' },

  'member.join': { category: 'members', label: 'Member joined' },
  'member.leave': { category: 'members', label: 'Member left' },
  'member.ban': { category: 'members', label: 'Member banned' },
  'member.unban': { category: 'members', label: 'Member unbanned' },
  'member.timeout': { category: 'members', label: 'Timeout changed' },
  'member.roles': { category: 'members', label: 'Member roles changed' },
  'member.nickname': { category: 'members', label: 'Nickname changed' },
  'member.boost': { category: 'members', label: 'Boost changed' },
  'member.flags': { category: 'members', label: 'Member onboarding flags changed' },
  'member.profile': { category: 'members', label: 'Username or avatar changed' },

  'channel.create': { category: 'server', label: 'Channel created', audited: true },
  'channel.delete': { category: 'server', label: 'Channel deleted', audited: true },
  'channel.update': { category: 'server', label: 'Channel changed', audited: true },
  'channel.permissions': { category: 'server', label: 'Channel permissions changed', audited: true },
  'channel.visibility': { category: 'server', label: 'Bot access to a channel changed' },
  'thread.create': { category: 'server', label: 'Thread created', audited: true },
  'thread.delete': { category: 'server', label: 'Thread deleted', audited: true },
  'thread.update': { category: 'server', label: 'Thread changed', audited: true },
  'thread.members': { category: 'server', label: 'Thread members changed' },
  'role.create': { category: 'server', label: 'Role created', audited: true },
  'role.delete': { category: 'server', label: 'Role deleted', audited: true },
  'role.update': { category: 'server', label: 'Role changed', audited: true },
  'webhook.update': { category: 'server', label: 'Webhooks changed', audited: true },
  'server.update': { category: 'server', label: 'Server settings changed', audited: true },
  'server.integrations': { category: 'server', label: 'Integrations changed', audited: true },
  'server.command_permissions': { category: 'server', label: 'Command permissions changed', audited: true },
  'expression.create': { category: 'server', label: 'Emoji, sticker or sound added', audited: true },
  'expression.delete': { category: 'server', label: 'Emoji, sticker or sound removed', audited: true },
  'expression.update': { category: 'server', label: 'Emoji, sticker or sound changed', audited: true },
  'invite.create': { category: 'server', label: 'Invite created', audited: true },
  'invite.delete': { category: 'server', label: 'Invite deleted', audited: true },
  'scheduled_event.create': { category: 'server', label: 'Scheduled event created', audited: true },
  'scheduled_event.update': { category: 'server', label: 'Scheduled event changed', audited: true },
  'scheduled_event.delete': { category: 'server', label: 'Scheduled event deleted', audited: true },
  'scheduled_event.interest': { category: 'server', label: 'Scheduled event interest changed' },
  'stage.create': { category: 'server', label: 'Stage started', audited: true },
  'stage.update': { category: 'server', label: 'Stage changed', audited: true },
  'stage.delete': { category: 'server', label: 'Stage ended', audited: true },
  'automod_rule.create': { category: 'server', label: 'Discord AutoMod rule created', audited: true },
  'automod_rule.update': { category: 'server', label: 'Discord AutoMod rule changed', audited: true },
  'automod_rule.delete': { category: 'server', label: 'Discord AutoMod rule deleted', audited: true },
  'config.update': { category: 'server', label: 'Bot settings changed' },
  'data.delete': { category: 'server', label: 'Stored data deleted' },
  'data.export': { category: 'server', label: 'Stored data exported' },

  'moderation.case': { category: 'moderation', label: 'Moderation action' },
  'moderation.case_edit': { category: 'moderation', label: 'Moderation case edited' },
  'moderation.spam': { category: 'moderation', label: 'Spam detected' },
  'moderation.raid': { category: 'moderation', label: 'Possible raid' },
  'moderation.suspicious_join': { category: 'moderation', label: 'Suspicious join' },
  'moderation.discord_automod': { category: 'moderation', label: 'Discord AutoMod acted' },

  'command.use': { category: 'commands', label: 'Command used' },

  'onboarding.step': { category: 'onboarding', label: 'Onboarding step completed' },
  'onboarding.complete': { category: 'onboarding', label: 'Onboarding completed' },

  'audit.entry': { category: 'audit', label: 'Audit log' },
} as const satisfies Record<string, EventInfo>;

export type EventType = keyof typeof EVENTS;
export const EVENT_TYPES = Object.keys(EVENTS) as EventType[];

export function eventInfo(type: EventType): EventInfo {
  return EVENTS[type];
}

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = Record<string, JsonValue>;

/** Live Discord objects for handlers that act on them. Message text travels only here, never in `data`. */
interface LivePayloads {
  'message.create': { message: Message<true>; recovered: boolean };
  'message.edit': { before: Message<true> | PartialMessage<true>; after: Message<true> };
  'message.delete': { messages: Array<Message<true> | PartialMessage<true>> };
  'message.bulk_delete': { messages: Array<Message<true> | PartialMessage<true>> };
  'reaction.add': { messageAuthor: User | null; user: User | null };
  'voice.join': VoiceState;
  'voice.leave': VoiceState;
  'voice.move': VoiceState;
  'voice.state': VoiceState;
  'presence.status': Presence;
  'presence.activity': Presence;
  'member.join': GuildMember;
  'member.flags': GuildMember;
  'command.use': { user: User };
  'audit.entry': GuildAuditLogsEntry;
}
type Live<T extends EventType> = T extends keyof LivePayloads ? LivePayloads[T] : undefined;

interface EventBase<T extends EventType> {
  type: T;
  guildId: string;
  occurredAt: Date;
  /** Who the event is about. */
  userId: string | null;
  /** Who caused it, when known. */
  actorId: string | null;
  channelId: string | null;
  data: JsonObject;
}

export type BotEvent = {
  [T in EventType]: EventBase<T> & { key: string; live: Live<T> };
}[EventType];

export type EventOf<T extends EventType> = Extract<BotEvent, { type: T }>;

/** What a publisher provides. Everything except the type and server is optional. */
export type EventInput = {
  [T in EventType]: Pick<EventBase<T>, 'type' | 'guildId'> &
    Partial<Omit<EventBase<T>, 'type' | 'guildId'>> & {
      /** Identifies the real-world event. Two events with the same id are one event seen twice. */
      id?: string;
    } & (Live<T> extends undefined ? { live?: undefined } : { live: Live<T> });
}[EventType];
