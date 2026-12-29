import { ApplicationCommandType, ContextMenuCommandBuilder } from 'discord.js';
import { userCommand } from '../../../core/command.js';
import { renderProfile } from '../views.js';

export default userCommand({
  category: 'analytics',
  defer: 'private',
  data: new ContextMenuCommandBuilder().setName('View activity').setType(ApplicationCommandType.User),
  async execute(ctx, interaction) {
    await interaction.editReply(
      await renderProfile(ctx, interaction.guildId, interaction.targetUser, 'week'),
    );
  },
});
