import { GuildScheduledEventStatus, PermissionsBitField, type Role } from 'discord.js';
import { changes, isEmpty, membership } from '../core/diff.js';
import { gatewayEvent } from '../core/event.js';

const rolePermissions = (role: Role) => new PermissionsBitField(role.permissions.bitfield).toArray();

export default [
  gatewayEvent('roleCreate', ({ pipeline }, role) => {
    pipeline.publish({
      type: 'role.create',
      id: role.id,
      guildId: role.guild.id,
      data: { role: role.toString(), name: role.name },
    });
  }),
  gatewayEvent('roleDelete', ({ pipeline }, role) => {
    pipeline.publish({
      type: 'role.delete',
      id: role.id,
      guildId: role.guild.id,
      data: { name: role.name, color: role.hexColor, permissions: rolePermissions(role) },
    });
  }),
  gatewayEvent('roleUpdate', ({ pipeline }, before, after) => {
    const data = changes(before, after, {
      name: (role) => role.name,
      color: (role) => role.hexColor,
      shownSeparately: (role) => role.hoist,
      mentionable: (role) => role.mentionable,
      position: (role) => role.rawPosition,
    });
    const granted = membership(rolePermissions(before), rolePermissions(after));
    if (granted.added.length > 0) data.permissionsAdded = granted.added;
    if (granted.removed.length > 0) data.permissionsRemoved = granted.removed;
    if (isEmpty(data)) return;
    pipeline.publish({
      type: 'role.update',
      guildId: after.guild.id,
      data: { role: after.toString(), ...data },
    });
  }),

  gatewayEvent('guildUpdate', ({ pipeline }, before, after) => {
    const data = changes(before, after, {
      name: (guild) => guild.name,
      description: (guild) => guild.description,
      icon: (guild) => guild.icon,
      banner: (guild) => guild.banner,
      ownerId: (guild) => guild.ownerId,
      verificationLevel: (guild) => guild.verificationLevel,
      explicitContentFilter: (guild) => guild.explicitContentFilter,
      mfaLevel: (guild) => guild.mfaLevel,
      systemChannel: (guild) => guild.systemChannelId,
      rulesChannel: (guild) => guild.rulesChannelId,
      afkChannel: (guild) => guild.afkChannelId,
      vanityUrl: (guild) => guild.vanityURLCode,
      boostLevel: (guild) => guild.premiumTier,
      features: (guild) => [...guild.features].sort(),
    });
    if (!isEmpty(data)) pipeline.publish({ type: 'server.update', guildId: after.id, data });
  }),

  gatewayEvent('webhooksUpdate', ({ pipeline }, channel) => {
    pipeline.publish({ type: 'webhook.update', guildId: channel.guildId, channelId: channel.id });
  }),
  gatewayEvent('guildIntegrationsUpdate', ({ pipeline }, guild) => {
    pipeline.publish({ type: 'server.integrations', guildId: guild.id });
  }),
  gatewayEvent('applicationCommandPermissionsUpdate', ({ pipeline }, update) => {
    pipeline.publish({
      type: 'server.command_permissions',
      guildId: update.guildId,
      data: { applicationId: update.applicationId, commandId: update.id },
    });
  }),

  ...(
    [
      ['emojiCreate', 'expression.create'],
      ['emojiDelete', 'expression.delete'],
    ] as const
  ).map(([name, type]) =>
    gatewayEvent(name, ({ pipeline }, emoji) => {
      pipeline.publish({
        type,
        id: emoji.id,
        guildId: emoji.guild.id,
        data: { kind: 'emoji', name: emoji.name },
      });
    }),
  ),
  gatewayEvent('emojiUpdate', ({ pipeline }, before, after) => {
    const data = changes(before, after, { name: (emoji) => emoji.name });
    if (isEmpty(data)) return;
    pipeline.publish({
      type: 'expression.update',
      guildId: after.guild.id,
      data: { kind: 'emoji', ...data },
    });
  }),

  ...(
    [
      ['stickerCreate', 'expression.create'],
      ['stickerDelete', 'expression.delete'],
    ] as const
  ).map(([name, type]) =>
    gatewayEvent(name, ({ pipeline }, sticker) => {
      if (!sticker.guildId) return;
      pipeline.publish({
        type,
        id: sticker.id,
        guildId: sticker.guildId,
        data: { kind: 'sticker', name: sticker.name },
      });
    }),
  ),
  gatewayEvent('stickerUpdate', ({ pipeline }, before, after) => {
    const data = changes(before, after, {
      name: (sticker) => sticker.name,
      description: (sticker) => sticker.description,
      tags: (sticker) => sticker.tags,
    });
    if (!after.guildId || isEmpty(data)) return;
    pipeline.publish({
      type: 'expression.update',
      guildId: after.guildId,
      data: { kind: 'sticker', ...data },
    });
  }),

  gatewayEvent('guildSoundboardSoundCreate', ({ pipeline }, sound) => {
    pipeline.publish({
      type: 'expression.create',
      id: sound.soundId,
      guildId: sound.guildId,
      data: { kind: 'sound', name: sound.name },
    });
  }),
  gatewayEvent('guildSoundboardSoundDelete', ({ pipeline }, sound) => {
    if (!sound.guildId) return;
    pipeline.publish({
      type: 'expression.delete',
      id: sound.soundId,
      guildId: sound.guildId,
      data: { kind: 'sound', name: sound.name ?? null },
    });
  }),
  gatewayEvent('guildSoundboardSoundUpdate', ({ pipeline }, before, after) => {
    if (!before) return;
    const data = changes(before, after, { name: (sound) => sound.name, volume: (sound) => sound.volume });
    if (isEmpty(data)) return;
    pipeline.publish({ type: 'expression.update', guildId: after.guildId, data: { kind: 'sound', ...data } });
  }),

  gatewayEvent('inviteCreate', ({ pipeline }, invite) => {
    if (!invite.guild) return;
    pipeline.publish({
      type: 'invite.create',
      id: invite.code,
      guildId: invite.guild.id,
      actorId: invite.inviterId,
      channelId: invite.channelId,
      data: { code: invite.code, maxUses: invite.maxUses, maxAgeSeconds: invite.maxAge },
    });
  }),
  gatewayEvent('inviteDelete', ({ pipeline }, invite) => {
    if (!invite.guild) return;
    pipeline.publish({
      type: 'invite.delete',
      id: invite.code,
      guildId: invite.guild.id,
      channelId: invite.channelId,
      data: { code: invite.code },
    });
  }),

  gatewayEvent('guildScheduledEventCreate', ({ pipeline }, event) => {
    pipeline.publish({
      type: 'scheduled_event.create',
      id: event.id,
      guildId: event.guildId,
      actorId: event.creatorId,
      channelId: event.channelId,
      data: { name: event.name, startsAt: event.scheduledStartAt?.toISOString() ?? null },
    });
  }),
  gatewayEvent('guildScheduledEventUpdate', ({ pipeline }, before, after) => {
    if (!before || before.partial) return;
    const data = changes(before, after, {
      name: (event) => event.name,
      status: (event) => GuildScheduledEventStatus[event.status] ?? null,
      startsAt: (event) => event.scheduledStartAt?.toISOString() ?? null,
      channelId: (event) => event.channelId,
      description: (event) => event.description,
    });
    if (isEmpty(data)) return;
    pipeline.publish({
      type: 'scheduled_event.update',
      guildId: after.guildId,
      channelId: after.channelId,
      data,
    });
  }),
  gatewayEvent('guildScheduledEventDelete', ({ pipeline }, event) => {
    pipeline.publish({
      type: 'scheduled_event.delete',
      id: event.id,
      guildId: event.guildId,
      data: { name: event.name ?? null },
    });
  }),
  ...(['guildScheduledEventUserAdd', 'guildScheduledEventUserRemove'] as const).map((name) =>
    gatewayEvent(name, ({ pipeline }, event, user) => {
      pipeline.publish({
        type: 'scheduled_event.interest',
        guildId: event.guildId,
        userId: user.id,
        actorId: user.id,
        data: { eventId: event.id, interested: name === 'guildScheduledEventUserAdd' },
      });
    }),
  ),

  ...(
    [
      ['stageInstanceCreate', 'stage.create'],
      ['stageInstanceDelete', 'stage.delete'],
    ] as const
  ).map(([name, type]) =>
    gatewayEvent(name, ({ pipeline }, stage) => {
      pipeline.publish({
        type,
        id: stage.id,
        guildId: stage.guildId,
        channelId: stage.channelId,
        data: { topic: stage.topic },
      });
    }),
  ),
  gatewayEvent('stageInstanceUpdate', ({ pipeline }, before, after) => {
    if (!before) return;
    const data = changes(before, after, { topic: (stage) => stage.topic });
    if (isEmpty(data)) return;
    pipeline.publish({ type: 'stage.update', guildId: after.guildId, channelId: after.channelId, data });
  }),

  ...(
    [
      ['autoModerationRuleCreate', 'automod_rule.create'],
      ['autoModerationRuleDelete', 'automod_rule.delete'],
    ] as const
  ).map(([name, type]) =>
    gatewayEvent(name, ({ pipeline }, rule) => {
      pipeline.publish({ type, id: rule.id, guildId: rule.guild.id, data: { name: rule.name } });
    }),
  ),
  gatewayEvent('autoModerationRuleUpdate', ({ pipeline }, before, after) => {
    pipeline.publish({
      type: 'automod_rule.update',
      guildId: after.guild.id,
      data: {
        name: after.name,
        ...(before && changes(before, after, { name: (rule) => rule.name, enabled: (rule) => rule.enabled })),
      },
    });
  }),
  gatewayEvent('autoModerationActionExecution', ({ pipeline }, execution) => {
    pipeline.publish({
      type: 'moderation.discord_automod',
      guildId: execution.guild.id,
      userId: execution.userId,
      channelId: execution.channelId,
      // The matched text stays out: message content is stored in one place only.
      data: { rule: execution.autoModerationRule?.name ?? execution.ruleId },
    });
  }),
];
