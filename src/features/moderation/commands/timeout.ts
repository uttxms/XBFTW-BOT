import { SlashCommandBuilder } from 'discord.js';
import { slashCommand } from '../../../core/command.js';
import { describeResult, readDuration, reasonOption } from '../options.js';

export default slashCommand({
  category: 'moderation',
  permissions: ['ModerateMembers'],
  botPermissions: ['ModerateMembers'],
  defer: 'private',
  data: new SlashCommandBuilder()
    .setName('timeout')
    .setDescription('Stop a member from talking for a while')
    .addUserOption((option) => option.setName('member').setDescription('Who').setRequired(true))
    .addStringOption((option) =>
      option.setName('duration').setDescription('For example 30m, 2h or 7d. Up to 28d').setRequired(true),
    )
    .addStringOption(reasonOption),
  async execute({ moderation }, interaction) {
    const target = interaction.options.getUser('member', true);
    const result = await moderation.act({
      guild: interaction.guild,
      action: 'TIMEOUT',
      target,
      moderator: interaction.member,
      reason: interaction.options.getString('reason', true),
      durationMs: readDuration(interaction, true),
      source: 'COMMAND',
    });
    await interaction.editReply({ embeds: [describeResult('TIMEOUT', target, result)] });
  },
});
