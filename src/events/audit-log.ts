import { AuditLogEvent, type GuildAuditLogsEntry } from 'discord.js';
import { gatewayEvent } from '../core/event.js';
import type { JsonValue } from '../pipeline/events.js';

export default gatewayEvent('guildAuditLogEntryCreate', ({ pipeline }, entry, guild) => {
  pipeline.publish({
    type: 'audit.entry',
    id: entry.id,
    guildId: guild.id,
    userId: entry.targetType === 'User' ? entry.targetId : null,
    actorId: entry.executorId,
    occurredAt: entry.createdAt,
    data: {
      action: actionName(entry.action),
      ...(entry.targetType !== 'User' && { target: describeTarget(entry) }),
      reason: entry.reason,
      ...Object.fromEntries(
        entry.changes.map(({ key, old, new: value }) => [key, { from: toJson(old), to: toJson(value) }]),
      ),
    },
    live: entry,
  });
});

/** `MemberBanAdd` becomes `Member ban add`. Actions newer than this library keep their number. */
export function actionName(action: AuditLogEvent): string {
  const name = AuditLogEvent[action] as string | undefined;
  if (!name) return `Action ${action}`;
  const words = name.replace(/(?<=[a-z])(?=[A-Z])/g, ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function describeTarget(entry: GuildAuditLogsEntry): string | null {
  if (!entry.targetId) return null;
  if (entry.targetType === 'Channel' || entry.targetType === 'Thread') return `<#${entry.targetId}>`;
  if (entry.targetType === 'Role') return `<@&${entry.targetId}>`;
  return entry.targetId;
}

function toJson(value: unknown): JsonValue {
  return value === undefined
    ? null
    : (JSON.parse(
        JSON.stringify(value, (_key, inner: unknown) => (typeof inner === 'bigint' ? String(inner) : inner)),
      ) as JsonValue);
}
