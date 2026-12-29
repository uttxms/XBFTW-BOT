import { ActionRowBuilder, ButtonBuilder, ButtonStyle, SlashCommandBuilder } from 'discord.js';
import { slashCommand } from '../../../core/command.js';
import { embed, success, truncate } from '../../../core/ui.js';
import { describeFields } from '../recovery-service.js';

export default slashCommand({
  category: 'protection',
  permissions: ['ManageGuild'],
  botPermissions: ['ManageChannels', 'ManageRoles'],
  cooldown: 10,
  defer: 'public',
  data: new SlashCommandBuilder()
    .setName('recover')
    .setDescription('Ask to restore channels from a snapshot. An administrator must approve it')
    .addIntegerOption((option) =>
      option.setName('snapshot').setDescription('Which snapshot').setRequired(true).setAutocomplete(true),
    )
    .addBooleanOption((option) =>
      option
        .setName('recreate-missing')
        .setDescription('Also create deleted channels again. Their messages cannot come back'),
    ),
  async autocomplete({ snapshots }, interaction) {
    const typed = String(interaction.options.getFocused());
    return (await snapshots.list(interaction.guildId))
      .filter(({ id }) => String(id).startsWith(typed))
      .map(({ id, reason, createdAt }) => ({
        name: `#${id} from ${createdAt.toISOString().slice(0, 16).replace('T', ' ')} UTC (${reason.toLowerCase()})`,
        value: id,
      }));
  },
  async execute({ recovery }, interaction) {
    const snapshotId = interaction.options.getInteger('snapshot', true);
    const recreate = interaction.options.getBoolean('recreate-missing') ?? false;
    const { plan, request } = await recovery.request(
      interaction.guild,
      snapshotId,
      recreate,
      interaction.user.id,
    );
    const notes = [
      ...(plan.missing.length > 0 && !recreate
        ? [
            `${plan.missing.length} deleted channels stay deleted. Set \`recreate-missing\` to bring them back.`,
          ]
        : []),
      ...(plan.hidden > 0 ? [`${plan.hidden} channels are hidden from me and are skipped.`] : []),
      `${plan.extra} channels created since then are not touched.`,
    ];
    if (!request) {
      await interaction.editReply({
        embeds: [success('Nothing to restore', ['The channels match the snapshot.', ...notes].join('\n'))],
      });
      return;
    }
    const lines = [
      ...plan.changed.map(({ saved, fields }) => `<#${saved.id}>: restore ${describeFields(fields)}`),
      ...(recreate ? plan.missing.map((channel) => `**#${channel.name}**: create again`) : []),
    ];
    await interaction.editReply({
      embeds: [
        embed(
          'warning',
          `Restore channels from snapshot #${snapshotId}?`,
          `${truncate(lines.join('\n'), 3000)}\n\n${notes.join('\n')}\n\nAn administrator must approve this within a day.`,
        ),
      ],
      components: [
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(`recovery:approve:${request.id}`)
            .setLabel('Approve and restore')
            .setStyle(ButtonStyle.Danger),
          new ButtonBuilder()
            .setCustomId(`recovery:reject:${request.id}`)
            .setLabel('Reject')
            .setStyle(ButtonStyle.Secondary),
        ),
      ],
    });
  },
});
