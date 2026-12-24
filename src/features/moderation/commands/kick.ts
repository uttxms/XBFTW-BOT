import { SlashCommandBuilder } from 'discord.js';
import { slashCommand } from '../../../core/command.js';
import { confirm } from '../../../core/ui.js';
import { describeResult, reasonOption } from '../options.js';

export default slashCommand({
  category: 'moderation',
  permissions: ['KickMembers'],
  botPermissions: ['KickMembers'],
  defer: 'private',
  data: new SlashCommandBuilder()
    .setName('kick')
    .setDescription('Remove a member. They can come back with an invite')
    .addUserOption((option) => option.setName('member').setDescription('Who').setRequired(true))
    .addStringOption(reasonOption),
  async execute({ moderation }, interaction) {
    const target = interaction.options.getUser('member', true);
    const reason = interaction.options.getString('reason', true);
    const confirmed = await confirm(interaction, {
      title: `Kick ${target.username}?`,
      description: `<@${target.id}>\n**Reason:** ${reason}`,
      confirmLabel: 'Kick',
    });
    if (!confirmed) return;
    const result = await moderation.act({
      guild: interaction.guild,
      action: 'KICK',
      target,
      moderator: interaction.member,
      reason,
      source: 'COMMAND',
    });
    await interaction.editReply({ embeds: [describeResult('KICK', target, result)] });
  },
});
