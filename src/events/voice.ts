import type { VoiceState } from 'discord.js';
import { changes, isEmpty } from '../core/diff.js';
import { gatewayEvent } from '../core/event.js';

const SWITCHES = {
  streaming: (state: VoiceState) => state.streaming ?? false,
  camera: (state: VoiceState) => state.selfVideo ?? false,
  selfMuted: (state: VoiceState) => state.selfMute ?? false,
  selfDeafened: (state: VoiceState) => state.selfDeaf ?? false,
  serverMuted: (state: VoiceState) => state.serverMute ?? false,
  serverDeafened: (state: VoiceState) => state.serverDeaf ?? false,
  suppressed: (state: VoiceState) => state.suppress ?? false,
};

export default [
  gatewayEvent('voiceStateUpdate', ({ pipeline }, before, after) => {
    const base = { guildId: after.guild.id, userId: after.id, live: after };
    if (!before.channelId && after.channelId) {
      pipeline.publish({ ...base, type: 'voice.join', channelId: after.channelId });
    } else if (before.channelId && !after.channelId) {
      pipeline.publish({ ...base, type: 'voice.leave', channelId: before.channelId });
    } else if (before.channelId !== after.channelId) {
      pipeline.publish({
        ...base,
        type: 'voice.move',
        channelId: after.channelId,
        data: { fromChannelId: before.channelId, toChannelId: after.channelId },
      });
    }
    // On joining or leaving, the switches change as a side effect.
    if (!before.channelId || !after.channelId) return;
    const switched = changes(before, after, SWITCHES);
    if (!isEmpty(switched)) {
      pipeline.publish({ ...base, type: 'voice.state', channelId: after.channelId, data: switched });
    }
  }),

  gatewayEvent('voiceChannelEffectSend', ({ pipeline }, effect) => {
    pipeline.publish({
      type: 'voice.effect',
      guildId: effect.guild.id,
      userId: effect.userId,
      actorId: effect.userId,
      channelId: effect.channelId,
      data: { emoji: effect.emoji?.toString() ?? null, soundId: effect.soundId?.toString() ?? null },
    });
  }),

  gatewayEvent('voiceChannelStatusUpdate', ({ pipeline }, before, after) => {
    pipeline.publish({
      type: 'voice.channel_status',
      guildId: after.guild.id,
      channelId: after.id,
      data: changes(before, after, { status: (channel) => channel.status ?? null }),
    });
  }),
];
