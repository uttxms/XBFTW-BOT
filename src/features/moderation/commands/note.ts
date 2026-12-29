import { SlashCommandBuilder } from 'discord.js';
import { slashCommand } from '../../../core/command.js';
import { describeResult, reasonOption } from '../options.js';

export default slashCommand({
  category: 'moderation',
  permissions: ['ModerateMembers'],
  defer: 'private',
  data: new SlashCommandBuilder()
    .setName('note')
    .setDescription('Add a private note about a member')
    .addUserOption((option) => option.setName('member').setDescription('Who').setRequired(true))
    .addStringOption(reasonOption),
  async execute({ moderation }, interaction) {
    const target = interaction.options.getUser('member', true);
    const result = await moderation.act({
      guild: interaction.guild,
      action: 'NOTE',
      target,
      moderator: interaction.member,
      reason: interaction.options.getString('reason', true),
      source: 'COMMAND',
    });
    await interaction.editReply({ embeds: [describeResult('NOTE', target, result)] });
  },
});
