import { SlashCommandBuilder } from 'discord.js';
import { slashCommand } from '../../../core/command.js';
import { METRICS, type Metric, type Period } from '../stats-service.js';
import { periodOption, renderLeaderboard } from '../views.js';

export default slashCommand({
  category: 'analytics',
  defer: 'public',
  data: new SlashCommandBuilder()
    .setName('leaderboard')
    .setDescription('Rank members by observed activity')
    .addStringOption((option) =>
      option
        .setName('by')
        .setDescription('What to rank by')
        .setRequired(true)
        .addChoices(...Object.entries(METRICS).map(([value, name]) => ({ name, value }))),
    )
    .addStringOption(periodOption),
  async execute(ctx, interaction) {
    const metric = interaction.options.getString('by', true) as Metric;
    const period = (interaction.options.getString('period') ?? 'week') as Period;
    await interaction.editReply(await renderLeaderboard(ctx, interaction.guildId, metric, period, 0));
  },
});
