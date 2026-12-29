import { SlashCommandBuilder } from 'discord.js';
import { slashCommand, subcommands } from '../../../core/command.js';
import { embed } from '../../../core/ui.js';
import { reasonOption } from '../../moderation/options.js';
import { confirmAndLock, describeLockdown } from '../lockdown-flow.js';

export default slashCommand({
  category: 'protection',
  permissions: ['Administrator'],
  botPermissions: ['ManageChannels', 'ManageRoles'],
  defer: 'private',
  data: new SlashCommandBuilder()
    .setName('lockdown')
    .setDescription('Lock every channel in an emergency')
    .addSubcommand((sub) =>
      sub.setName('start').setDescription('Lock all channels').addStringOption(reasonOption),
    )
    .addSubcommand((sub) =>
      sub
        .setName('lift')
        .setDescription('Restore the permissions from before the lockdown')
        .addStringOption(reasonOption),
    )
    .addSubcommand((sub) => sub.setName('status').setDescription('Show whether a lockdown is active')),
  execute: subcommands({
    start: (ctx, interaction) =>
      confirmAndLock(ctx, interaction, interaction.options.getString('reason', true)),
    async lift({ locks }, interaction) {
      const reason = interaction.options.getString('reason', true);
      const result = await locks.endLockdown(interaction.guild, interaction.member, reason);
      const note =
        result.failed.length > 0
          ? 'Run this command again to retry the rest.'
          : 'Channels locked one by one with /lock stay locked.';
      await interaction.editReply({
        embeds: [describeLockdown('The lockdown is lifted', 'restored', result, note)],
      });
    },
    async status({ locks }, interaction) {
      const active = await locks.activeLockdown(interaction.guildId);
      const total = await locks.lockCount(interaction.guildId);
      const other = total - (active?._count.locks ?? 0);
      await interaction.editReply({
        embeds: [
          active
            ? embed(
                'danger',
                'Lockdown active',
                `Started <t:${Math.floor(active.startedAt.getTime() / 1000)}:R> by <@${active.startedBy}>\n` +
                  `**Reason:** ${active.reason}\n**Channels:** ${active._count.locks}`,
              )
            : embed(
                'success',
                'No lockdown',
                other > 0 ? `${other} channels are locked one by one.` : undefined,
              ),
        ],
      });
    },
  }),
});
