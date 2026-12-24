import { gatewayEvent } from '../core/event.js';
import { publishMessage } from '../features/analytics/observation.js';

export default [
  gatewayEvent('messageCreate', ({ pipeline }, message) => {
    if (message.inGuild()) publishMessage(pipeline, message, false);
  }),

  gatewayEvent('messageUpdate', ({ pipeline }, before, after) => {
    // Discord also sends updates when a link preview loads or a message is pinned. Those are not edits.
    if (!after.inGuild() || !after.editedAt || before.editedTimestamp === after.editedTimestamp) return;
    if (after.author.id === after.client.user.id) return;
    // For a message sent before the bot started, the last edit may be an old one that it already knows.
    if (before.partial && Date.now() - after.editedAt.getTime() > 5 * 60_000) return;
    pipeline.publish({
      type: 'message.edit',
      id: `${after.id}:${after.editedAt.getTime()}`,
      guildId: after.guildId,
      userId: after.author.id,
      actorId: after.author.id,
      channelId: after.channelId,
      occurredAt: after.editedAt,
      data: { messageId: after.id },
      live: { before: before as typeof after, after },
    });
  }),

  gatewayEvent('messageDelete', ({ pipeline }, message) => {
    if (!message.inGuild() || message.author?.id === message.client.user.id) return;
    pipeline.publish({
      type: 'message.delete',
      id: message.id,
      guildId: message.guildId,
      userId: message.author?.id ?? null,
      channelId: message.channelId,
      data: { messageId: message.id },
      live: { messages: [message] },
    });
  }),

  gatewayEvent('messageDeleteBulk', ({ pipeline }, messages, channel) => {
    pipeline.publish({
      type: 'message.bulk_delete',
      id: messages.firstKey(),
      guildId: channel.guildId,
      channelId: channel.id,
      data: { count: messages.size },
      live: { messages: [...messages.values()] },
    });
  }),

  gatewayEvent('channelPinsUpdate', ({ pipeline }, channel) => {
    if (channel.isDMBased()) return;
    pipeline.publish({ type: 'message.pins', guildId: channel.guildId, channelId: channel.id });
  }),

  ...(['messagePollVoteAdd', 'messagePollVoteRemove'] as const).map((name) =>
    gatewayEvent(name, ({ pipeline }, answer, userId) => {
      const { message } = answer.poll;
      if (!message.guildId) return;
      pipeline.publish({
        type: 'message.poll_vote',
        guildId: message.guildId,
        userId,
        actorId: userId,
        channelId: message.channelId,
        data: { messageId: message.id, answerId: answer.id, voted: name === 'messagePollVoteAdd' },
      });
    }),
  ),

  gatewayEvent('messageReactionAdd', ({ pipeline }, reaction, user) => {
    const { message } = reaction;
    if (!message.guildId) return;
    pipeline.publish({
      type: 'reaction.add',
      guildId: message.guildId,
      userId: user.id,
      actorId: user.id,
      channelId: message.channelId,
      data: { messageId: message.id, emoji: reaction.emoji.toString() },
      live: { user: user.partial ? null : user, messageAuthor: message.author },
    });
  }),

  gatewayEvent('messageReactionRemove', ({ pipeline }, reaction, user) => {
    const { message } = reaction;
    if (!message.guildId) return;
    pipeline.publish({
      type: 'reaction.remove',
      guildId: message.guildId,
      userId: user.id,
      channelId: message.channelId,
      data: { messageId: message.id, emoji: reaction.emoji.toString() },
    });
  }),

  gatewayEvent('messageReactionRemoveAll', ({ pipeline }, message) => {
    if (!message.guildId) return;
    pipeline.publish({
      type: 'reaction.clear',
      guildId: message.guildId,
      channelId: message.channelId,
      data: { messageId: message.id },
    });
  }),

  gatewayEvent('messageReactionRemoveEmoji', ({ pipeline }, reaction) => {
    if (!reaction.message.guildId) return;
    pipeline.publish({
      type: 'reaction.clear',
      guildId: reaction.message.guildId,
      channelId: reaction.message.channelId,
      data: { messageId: reaction.message.id, emoji: reaction.emoji.toString() },
    });
  }),
];
