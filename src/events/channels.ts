import {
  ChannelType,
  OverwriteType,
  PermissionsBitField,
  type GuildChannel,
  type NonThreadGuildBasedChannel,
} from 'discord.js';
import { isHidden, readOverwrites, type Overwrite } from '../core/channels.js';
import { changes, isEmpty, membership } from '../core/diff.js';
import { gatewayEvent } from '../core/event.js';
import type { JsonObject, JsonValue } from '../pipeline/events.js';

const typeName = (channel: { type: ChannelType }) => ChannelType[channel.type] ?? String(channel.type);

const property =
  (name: string) =>
  (channel: GuildChannel): JsonValue =>
    (channel as unknown as Record<string, JsonValue>)[name] ?? null;

const CHANNEL_PROPERTIES = {
  name: property('name'),
  type: typeName,
  category: property('parentId'),
  position: (channel: GuildChannel) => channel.rawPosition,
  topic: property('topic'),
  ageRestricted: property('nsfw'),
  slowmodeSeconds: property('rateLimitPerUser'),
  bitrate: property('bitrate'),
  userLimit: property('userLimit'),
  region: property('rtcRegion'),
};

/** What changed in each role's or member's channel permissions. */
export function describePermissionChanges(before: Overwrite[], after: Overwrite[]): JsonObject {
  const old = new Map(before.map((entry) => [entry.id, entry]));
  const now = new Map(after.map((entry) => [entry.id, entry]));
  const result: JsonObject = {};
  for (const id of new Set([...old.keys(), ...now.keys()])) {
    const describe = (entry: Overwrite | undefined) => ({
      allowed: new PermissionsBitField(BigInt(entry?.allow ?? 0)).toArray(),
      denied: new PermissionsBitField(BigInt(entry?.deny ?? 0)).toArray(),
    });
    const from = describe(old.get(id));
    const to = describe(now.get(id));
    const allow = membership(from.allowed, to.allowed);
    const deny = membership(from.denied, to.denied);
    const change: JsonObject = {
      ...(allow.added.length > 0 && { allowed: allow.added }),
      ...(deny.added.length > 0 && { denied: deny.added }),
      ...((allow.removed.length > 0 || deny.removed.length > 0) && {
        reset: [...allow.removed, ...deny.removed].filter(
          (name) => !allow.added.includes(name) && !deny.added.includes(name),
        ),
      }),
    };
    if (isEmpty(change)) continue;
    const isMember = Number((now.get(id) ?? old.get(id))?.type) === Number(OverwriteType.Member);
    result[isMember ? `<@${id}>` : `<@&${id}>`] = change;
  }
  return result;
}

export default [
  gatewayEvent('channelCreate', ({ pipeline }, channel) => {
    if (isHidden(channel)) return;
    pipeline.publish({
      type: 'channel.create',
      id: channel.id,
      guildId: channel.guildId,
      channelId: channel.id,
      data: { name: channel.name, type: typeName(channel) },
    });
  }),

  gatewayEvent('channelDelete', ({ pipeline }, channel) => {
    if (channel.isDMBased()) return;
    pipeline.publish({
      type: 'channel.delete',
      id: channel.id,
      guildId: channel.guildId,
      channelId: channel.id,
      data: { name: isHidden(channel) ? null : channel.name, type: typeName(channel) },
    });
  }),

  gatewayEvent('channelUpdate', ({ pipeline }, before, after) => {
    if (before.isDMBased() || after.isDMBased()) return;
    const base = { guildId: after.guildId, channelId: after.id };
    if (isHidden(before) || isHidden(after)) {
      // One side is masked by Discord, so a comparison would report changes that never happened.
      if (isHidden(before) !== isHidden(after)) {
        pipeline.publish({ ...base, type: 'channel.visibility', data: { visibleToBot: !isHidden(after) } });
      }
      return;
    }
    const data = changes(before as GuildChannel, after as GuildChannel, CHANNEL_PROPERTIES);
    if (!isEmpty(data)) pipeline.publish({ ...base, type: 'channel.update', data });

    const permissions = describePermissionChanges(overwritesOf(before), overwritesOf(after));
    if (!isEmpty(permissions)) {
      pipeline.publish({ ...base, type: 'channel.permissions', data: permissions });
    }
  }),

  gatewayEvent('threadCreate', ({ pipeline }, thread, isNew) => {
    if (!isNew) return;
    pipeline.publish({
      type: 'thread.create',
      id: thread.id,
      guildId: thread.guildId,
      userId: thread.ownerId,
      channelId: thread.id,
      data: { name: thread.name, parentId: thread.parentId },
    });
  }),

  gatewayEvent('threadDelete', ({ pipeline }, thread) => {
    pipeline.publish({
      type: 'thread.delete',
      id: thread.id,
      guildId: thread.guildId,
      channelId: thread.id,
      data: { name: thread.name, parentId: thread.parentId },
    });
  }),

  gatewayEvent('threadUpdate', ({ pipeline }, before, after) => {
    const data = changes(before, after, {
      name: (thread) => thread.name,
      archived: (thread) => thread.archived,
      locked: (thread) => thread.locked,
      slowmodeSeconds: (thread) => thread.rateLimitPerUser,
      tags: (thread) => thread.appliedTags,
    });
    if (isEmpty(data)) return;
    pipeline.publish({ type: 'thread.update', guildId: after.guildId, channelId: after.id, data });
  }),

  gatewayEvent('threadMembersUpdate', ({ pipeline }, added, removed, thread) => {
    pipeline.publish({
      type: 'thread.members',
      guildId: thread.guildId,
      channelId: thread.id,
      data: {
        added: [...added.keys()].map((id) => `<@${id}>`),
        removed: [...removed.keys()].map((id) => `<@${id}>`),
      },
    });
  }),
];

const overwritesOf = (channel: NonThreadGuildBasedChannel) => readOverwrites(channel.permissionOverwrites);
