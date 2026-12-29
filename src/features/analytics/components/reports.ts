import { component } from '../../../core/command.js';
import { UserError } from '../../../core/errors.js';
import { isMetric, isPeriod } from '../stats-service.js';
import { renderLeaderboard, renderProfile } from '../views.js';

export default [
  component({
    id: 'profile',
    async execute(ctx, interaction, [userId]) {
      const period = interaction.isStringSelectMenu() ? interaction.values[0] : undefined;
      if (!userId || !isPeriod(period)) throw new UserError('That period does not exist.');
      await interaction.deferUpdate();
      const user = await ctx.client.users.fetch(userId);
      await interaction.editReply(await renderProfile(ctx, interaction.guildId, user, period));
    },
  }),
  component({
    id: 'board',
    async execute(ctx, interaction, [metric, currentPeriod, page = '0']) {
      const period = interaction.isStringSelectMenu() ? interaction.values[0] : currentPeriod;
      if (!isMetric(metric) || !isPeriod(period)) throw new UserError('That leaderboard does not exist.');
      await interaction.deferUpdate();
      await interaction.editReply(
        await renderLeaderboard(ctx, interaction.guildId, metric, period, Number(page)),
      );
    },
  }),
];
