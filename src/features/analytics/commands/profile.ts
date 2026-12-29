import { SlashCommandBuilder } from 'discord.js';
import { slashCommand } from '../../../core/command.js';
import type { Period } from '../stats-service.js';
import { periodOption, renderProfile } from '../views.js';

export default slashCommand({
  category: 'analytics',
  defer: 'public',
  data: new SlashCommandBuilder()
    .setName('profile')
    .setDescription('Show observed activity of a member')
    .addUserOption((option) => option.setName('member').setDescription('You if left out'))
    .addStringOption(periodOption),
  async execute(ctx, interaction) {
    const user = interaction.options.getUser('member') ?? interaction.user;
    const period = (interaction.options.getString('period') ?? 'week') as Period;
    await interaction.editReply(await renderProfile(ctx, interaction.guildId, user, period));
  },
});
