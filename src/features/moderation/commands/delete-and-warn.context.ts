import { ApplicationCommandType, ContextMenuCommandBuilder } from 'discord.js';
import { messageCommand } from '../../../core/command.js';
import { reasonForm } from '../reason-form.js';

export default messageCommand({
  category: 'moderation',
  permissions: ['ModerateMembers', 'ManageMessages'],
  data: new ContextMenuCommandBuilder().setName('Delete and warn').setType(ApplicationCommandType.Message),
  async execute(_ctx, interaction) {
    const { targetMessage } = interaction;
    await interaction.showModal(
      reasonForm('WARN', targetMessage.author.id, { channelId: interaction.channelId, id: targetMessage.id }),
    );
  },
});
