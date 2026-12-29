import { SlashCommandBuilder } from 'discord.js';
import { slashCommand } from '../../../core/command.js';
import { UserError } from '../../../core/errors.js';
import { describeResult, reasonOption } from '../options.js';

export default slashCommand({
  category: 'moderation',
  permissions: ['BanMembers'],
  botPermissions: ['BanMembers'],
  defer: 'private',
  data: new SlashCommandBuilder()
    .setName('unban')
    .setDescription('Lift a ban')
    .addStringOption((option) =>
      option
        .setName('user')
        .setDescription('Pick from the ban list or paste a user id')
        .setRequired(true)
        .setAutocomplete(true),
    )
    .addStringOption(reasonOption),
  async autocomplete(_ctx, interaction) {
    const typed = interaction.options.getFocused().toLowerCase();
    const bans = await interaction.guild.bans.fetch({ limit: 1000 });
    return bans
      .filter(({ user }) => user.username.toLowerCase().includes(typed) || user.id.startsWith(typed))
      .first(25)
      .map(({ user, reason }) => ({ name: `${user.username} (${reason ?? 'no reason'})`, value: user.id }));
  },
  async execute({ moderation, client }, interaction) {
    const id = interaction.options.getString('user', true);
    if (!/^\d{17,20}$/.test(id)) throw new UserError('Pick someone from the list or paste a user id.');
    const target = await client.users.fetch(id);
    const result = await moderation.act({
      guild: interaction.guild,
      action: 'UNBAN',
      target,
      moderator: interaction.member,
      reason: interaction.options.getString('reason', true),
      source: 'COMMAND',
    });
    await interaction.editReply({ embeds: [describeResult('UNBAN', target, result)] });
  },
});
