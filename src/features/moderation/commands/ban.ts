import { SlashCommandBuilder } from 'discord.js';
import { slashCommand } from '../../../core/command.js';
import { formatDuration } from '../../../core/time.js';
import { confirm } from '../../../core/ui.js';
import { describeResult, readDuration, reasonOption } from '../options.js';

export default slashCommand({
  category: 'moderation',
  permissions: ['BanMembers'],
  botPermissions: ['BanMembers'],
  defer: 'private',
  data: new SlashCommandBuilder()
    .setName('ban')
    .setDescription('Ban someone, whether they are in the server or not')
    .addUserOption((option) => option.setName('user').setDescription('Who, or a user id').setRequired(true))
    .addStringOption(reasonOption)
    .addStringOption((option) =>
      option.setName('duration').setDescription('For a temporary ban, for example 7d. Permanent if left out'),
    )
    .addIntegerOption((option) =>
      option
        .setName('delete-messages')
        .setDescription('Also delete their recent messages')
        .addChoices(
          { name: 'Last hour', value: 3_600 },
          { name: 'Last 24 hours', value: 86_400 },
          { name: 'Last 7 days', value: 604_800 },
        ),
    ),
  async execute({ moderation }, interaction) {
    const target = interaction.options.getUser('user', true);
    const reason = interaction.options.getString('reason', true);
    const durationMs = readDuration(interaction, false);
    const deleteMessageSeconds = interaction.options.getInteger('delete-messages') ?? 0;
    const confirmed = await confirm(interaction, {
      title: `Ban ${target.username}?`,
      description: [
        `<@${target.id}>`,
        `**Reason:** ${reason}`,
        `**Length:** ${durationMs ? formatDuration(durationMs / 1000) : 'permanent'}`,
        ...(deleteMessageSeconds
          ? [`Messages from the last ${formatDuration(deleteMessageSeconds)} will be deleted.`]
          : []),
      ].join('\n'),
      confirmLabel: 'Ban',
    });
    if (!confirmed) return;
    const result = await moderation.act({
      guild: interaction.guild,
      action: 'BAN',
      target,
      moderator: interaction.member,
      reason,
      source: 'COMMAND',
      deleteMessageSeconds,
      ...(durationMs && { durationMs }),
    });
    await interaction.editReply({ embeds: [describeResult('BAN', target, result)] });
  },
});
