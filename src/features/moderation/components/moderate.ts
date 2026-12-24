import { MessageFlags } from 'discord.js';
import { modal } from '../../../core/command.js';
import { UserError } from '../../../core/errors.js';
import { parseDuration } from '../../../core/time.js';
import { MEMBER_ACTIONS } from '../moderation-service.js';
import { describeResult } from '../options.js';

export default modal({
  id: 'moderate',
  permissions: ['ModerateMembers'],
  async execute({ client, moderation }, interaction, [actionName, userId, channelId, messageId]) {
    const action = MEMBER_ACTIONS.find((name) => name === actionName);
    if (!action || !userId) throw new UserError('Unknown action.');
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    let durationMs: number | undefined;
    if (action === 'TIMEOUT') {
      durationMs = parseDuration(interaction.fields.getTextInputValue('duration')) ?? undefined;
      if (!durationMs) throw new UserError('Write a duration like `30m`, `2h` or `7d`.');
    }
    const target = await client.users.fetch(userId);
    const result = await moderation.act({
      guild: interaction.guild,
      action,
      target,
      moderator: interaction.member,
      reason: interaction.fields.getTextInputValue('reason'),
      source: 'COMMAND',
      ...(durationMs && { durationMs }),
    });
    const view = describeResult(action, target, result);

    if (channelId && messageId) {
      const channel = interaction.guild.channels.cache.get(channelId) ?? interaction.channel;
      const deletable =
        channel?.isTextBased() && channel.permissionsFor(interaction.member).has('ManageMessages');
      const deleted =
        deletable &&
        (await channel.messages.delete(messageId).then(
          () => true,
          () => false,
        ));
      view.addFields({ name: 'Message', value: deleted ? 'Deleted' : 'I could not delete it' });
    }
    await interaction.editReply({ embeds: [view] });
  },
});
