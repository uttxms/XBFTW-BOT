import { SlashCommandBuilder, type SlashCommandIntegerOption } from 'discord.js';
import { slashCommand, subcommands } from '../../../core/command.js';
import { embed, success } from '../../../core/ui.js';
import { renderCases } from '../case-list.js';
import { caseLine, reasonOption } from '../options.js';

const numberOption = (option: SlashCommandIntegerOption) =>
  option
    .setName('number')
    .setDescription('The case number')
    .setMinValue(1)
    .setRequired(true)
    .setAutocomplete(true);

export default slashCommand({
  category: 'moderation',
  permissions: ['ModerateMembers'],
  defer: 'private',
  data: new SlashCommandBuilder()
    .setName('case')
    .setDescription('Look up and correct moderation cases')
    .addSubcommand((sub) =>
      sub
        .setName('list')
        .setDescription('Case history of the server or of one person')
        .addUserOption((option) => option.setName('user').setDescription('Only cases about this person')),
    )
    .addSubcommand((sub) =>
      sub.setName('view').setDescription('Show one case with its edits').addIntegerOption(numberOption),
    )
    .addSubcommand((sub) =>
      sub
        .setName('edit')
        .setDescription('Change the reason of a case')
        .addIntegerOption(numberOption)
        .addStringOption(reasonOption),
    )
    .addSubcommand((sub) =>
      sub
        .setName('void')
        .setDescription('Keep a case on record but stop it from counting')
        .addIntegerOption(numberOption)
        .addStringOption(reasonOption),
    ),
  async autocomplete({ cases }, interaction) {
    const typed = String(interaction.options.getFocused());
    const recent = await cases.list(interaction.guildId, {}, 0, 100);
    return recent.cases
      .filter((record) => String(record.number).startsWith(typed))
      .map((record) => ({
        name: `#${record.number} ${record.type.toLowerCase()}: ${record.reason}`,
        value: record.number,
      }));
  },
  execute: subcommands({
    async list(ctx, interaction) {
      const target = interaction.options.getUser('user');
      await interaction.editReply(await renderCases(ctx, interaction.guildId, target?.id ?? null, 0));
    },
    async view({ cases }, interaction) {
      const record = await cases.get(interaction.guildId, interaction.options.getInteger('number', true));
      const edits = record.edits.map(
        (edit) => `<t:${Math.floor(edit.editedAt.getTime() / 1000)}:f> <@${edit.editorId}>: ${edit.change}`,
      );
      await interaction.editReply({
        embeds: [
          embed(
            'info',
            `Case #${record.number}`,
            [
              caseLine(record),
              `**Source:** ${record.source.toLowerCase()}`,
              ...(edits.length > 0 ? ['', '**Edits**', ...edits] : []),
            ].join('\n'),
          ),
        ],
      });
    },
    async edit({ cases, pipeline }, interaction) {
      const number = interaction.options.getInteger('number', true);
      const reason = interaction.options.getString('reason', true);
      await cases.editReason(interaction.guildId, number, interaction.user.id, reason);
      pipeline.publish({
        type: 'moderation.case_edit',
        guildId: interaction.guildId,
        actorId: interaction.user.id,
        data: { case: number, reason },
      });
      await interaction.editReply({ embeds: [success(`Case #${number} was updated`, reason)] });
    },
    async void({ cases, pipeline }, interaction) {
      const number = interaction.options.getInteger('number', true);
      const reason = interaction.options.getString('reason', true);
      await cases.void(interaction.guildId, number, interaction.user.id, reason);
      pipeline.publish({
        type: 'moderation.case_edit',
        guildId: interaction.guildId,
        actorId: interaction.user.id,
        data: { case: number, voided: true, reason },
      });
      await interaction.editReply({
        embeds: [success(`Case #${number} is void`, 'It stays on record and no longer counts as a warning.')],
      });
    },
  }),
});
