import { SlashCommandBuilder } from 'discord.js';
import { slashCommand } from '../../../core/command.js';
import { success } from '../../../core/ui.js';
import { reasonOption } from '../../moderation/options.js';
import { LOCKABLE_CHANNELS } from '../lock-service.js';
import { lockableChannel } from '../target-channel.js';

export default slashCommand({
  category: 'protection',
  permissions: ['ManageChannels'],
  botPermissions: ['ManageChannels', 'ManageRoles'],
  defer: 'private',
  data: new SlashCommandBuilder()
    .setName('unlock')
    .setDescription('Give a channel back its permissions from before the lock')
    .addStringOption(reasonOption)
    .addChannelOption((option) =>
      option
        .setName('channel')
        .setDescription('This channel if left out')
        .addChannelTypes(...LOCKABLE_CHANNELS),
    ),
  async execute({ locks }, interaction) {
    const channel = lockableChannel(interaction);
    const record = await locks.unlock(
      channel,
      interaction.member,
      interaction.options.getString('reason', true),
    );
    await interaction.editReply({
      embeds: [
        success('Channel unlocked', `<#${channel.id}>\n${record.reason}`).setFooter({
          text: `Case #${record.number}`,
        }),
      ],
    });
  },
});
