import { ApplicationCommandType, ContextMenuCommandBuilder } from 'discord.js';
import { userCommand } from '../../../core/command.js';
import { reasonForm } from '../reason-form.js';

export default userCommand({
  category: 'moderation',
  permissions: ['ModerateMembers'],
  data: new ContextMenuCommandBuilder().setName('Warn member').setType(ApplicationCommandType.User),
  async execute(_ctx, interaction) {
    await interaction.showModal(reasonForm('WARN', interaction.targetId));
  },
});
