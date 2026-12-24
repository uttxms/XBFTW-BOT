import { SlashCommandBuilder } from 'discord.js';
import { slashCommand } from '../../../core/command.js';
import { UserError } from '../../../core/errors.js';
import { success } from '../../../core/ui.js';
import { DATASETS, type Dataset } from '../export-service.js';
import type { Period } from '../stats-service.js';
import { number, periodOption } from '../views.js';

export default slashCommand({
  category: 'analytics',
  permissions: ['Administrator'],
  cooldown: 30,
  defer: 'private',
  data: new SlashCommandBuilder()
    .setName('export')
    .setDescription("Download this server's data as a CSV file")
    .addStringOption((option) =>
      option
        .setName('data')
        .setDescription('What to export')
        .setRequired(true)
        .addChoices(...Object.entries(DATASETS).map(([value, name]) => ({ name, value }))),
    )
    .addStringOption(periodOption),
  async execute({ exports, pipeline }, interaction) {
    const dataset = interaction.options.getString('data', true) as Dataset;
    const period = (interaction.options.getString('period') ?? 'week') as Period;
    const result = await exports.csv(interaction.guildId, dataset, period);
    if (!result) throw new UserError('There is no such data for that period yet.');
    pipeline.publish({
      type: 'data.export',
      guildId: interaction.guildId,
      actorId: interaction.user.id,
      data: { dataset, period, rows: result.rows },
    });
    await interaction.editReply({
      embeds: [
        success(
          DATASETS[dataset],
          `${number(result.rows)} rows.${result.truncated ? ' **There is more.** Choose a shorter period to get everything.' : ''}`,
        ),
      ],
      files: [result.file],
    });
  },
});
