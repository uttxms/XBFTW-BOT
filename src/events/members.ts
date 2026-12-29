import { GuildMemberFlagsBitField, type GuildMember } from 'discord.js';
import { changes, isEmpty, membership } from '../core/diff.js';
import { gatewayEvent } from '../core/event.js';
import { DAY_MS } from '../core/time.js';

export default [
  gatewayEvent('guildMemberAdd', ({ pipeline }, member) => {
    pipeline.publish({
      type: 'member.join',
      id: `${member.id}:${member.joinedTimestamp ?? Date.now()}`,
      guildId: member.guild.id,
      userId: member.id,
      occurredAt: member.joinedAt ?? new Date(),
      data: {
        username: member.user.username,
        bot: member.user.bot,
        accountAgeDays: Math.floor((Date.now() - member.user.createdTimestamp) / DAY_MS),
        memberCount: member.guild.memberCount,
      },
      live: member,
    });
  }),

  gatewayEvent('guildMemberRemove', ({ pipeline, sessions }, member) => {
    // Discord sends no offline event for someone who left, so their sessions end here.
    sessions.endMember(member.guild.id, member.id);
    pipeline.publish({
      type: 'member.leave',
      guildId: member.guild.id,
      userId: member.id,
      data: {
        username: member.user.username ?? null,
        daysInServer: member.joinedTimestamp
          ? Math.floor((Date.now() - member.joinedTimestamp) / DAY_MS)
          : null,
        roleIds: member.partial ? null : member.roles.cache.map((role) => role.id),
        memberCount: member.guild.memberCount,
      },
    });
  }),

  gatewayEvent('guildMemberUpdate', ({ pipeline }, before, after) => {
    const base = { guildId: after.guild.id, userId: after.id };
    // Without the earlier state there is nothing to compare with, and guessing would invent changes.
    if (before.partial) return;

    const roles = membership(before.roles.cache.keys(), after.roles.cache.keys());
    if (roles.added.length + roles.removed.length > 0) {
      pipeline.publish({
        ...base,
        type: 'member.roles',
        data: { added: roles.added.map(mention), removed: roles.removed.map(mention) },
      });
    }
    const publishChange = (
      type: 'member.nickname' | 'member.timeout' | 'member.boost',
      name: string,
      read: (member: GuildMember) => string | null,
    ) => {
      const data = changes(before, after, { [name]: read });
      if (!isEmpty(data)) pipeline.publish({ ...base, type, data });
    };
    publishChange('member.nickname', 'nickname', (member) => member.nickname);
    publishChange(
      'member.timeout',
      'until',
      (member) => member.communicationDisabledUntil?.toISOString() ?? null,
    );
    publishChange('member.boost', 'since', (member) => member.premiumSince?.toISOString() ?? null);

    const flags = changes(before, after, {
      flags: (member) => new GuildMemberFlagsBitField(member.flags.bitfield).toArray(),
      passedScreening: (member) => !member.pending,
    });
    if (!isEmpty(flags)) pipeline.publish({ ...base, type: 'member.flags', data: flags, live: after });
  }),

  gatewayEvent('userUpdate', ({ client, pipeline }, before, after) => {
    if (before.partial) return;
    const data = changes(before, after, {
      username: (user) => user.username ?? null,
      displayName: (user) => user.globalName ?? null,
      avatar: (user) => user.avatar ?? null,
    });
    if (isEmpty(data)) return;
    for (const guild of client.guilds.cache.values()) {
      if (guild.members.cache.has(after.id)) {
        pipeline.publish({ type: 'member.profile', guildId: guild.id, userId: after.id, data });
      }
    }
  }),

  gatewayEvent('guildBanAdd', ({ pipeline }, ban) => {
    pipeline.publish({ type: 'member.ban', guildId: ban.guild.id, userId: ban.user.id });
  }),
  gatewayEvent('guildBanRemove', ({ pipeline }, ban) => {
    pipeline.publish({ type: 'member.unban', guildId: ban.guild.id, userId: ban.user.id });
  }),
];

const mention = (roleId: string) => `<@&${roleId}>`;
