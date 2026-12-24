import { SlashCommandBuilder } from 'discord.js';
import { slashCommand, subcommands } from '../../../core/command.js';
import { embed, success } from '../../../core/ui.js';

export default slashCommand({
  category: 'protection',
  permissions: ['Administrator'],
  defer: 'private',
  data: new SlashCommandBuilder()
    .setName('snapshot')
    .setDescription('Save channel settings and permissions for later recovery')
    .addSubcommand((sub) => sub.setName('create').setDescription('Save all channels now'))
    .addSubcommand((sub) => sub.setName('list').setDescription('Show saved snapshots')),
  execute: subcommands({
    async create({ snapshots }, interaction) {
      const snapshot = await snapshots.take(interaction.guild, 'MANUAL', interaction.user.id);
      const hidden = snapshot?.hiddenChannels ?? 0;
      await interaction.editReply({
        embeds: [
          success(
            `Snapshot #${snapshot?.id} saved`,
            hidden > 0
              ? `${hidden} channel${hidden === 1 ? ' is' : 's are'} not included, because I cannot see ${hidden === 1 ? 'it' : 'them'}.`
              : 'All channels are included.',
          ),
        ],
      });
    },
    async list({ snapshots }, interaction) {
      const saved = await snapshots.list(interaction.guildId);
      await interaction.editReply({
        embeds: [
          embed(
            'info',
            'Channel snapshots',
            saved
              .map(
                ({ id, reason, createdAt }) =>
                  `**#${id}** <t:${Math.floor(createdAt.getTime() / 1000)}:f> ${reason.replaceAll('_', ' ').toLowerCase()}`,
              )
              .join('\n') || 'None yet. I save one every 6 hours when something changed.',
          ),
        ],
      });
    },
  }),
});
