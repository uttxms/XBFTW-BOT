import { ChannelType, SlashCommandBuilder } from 'discord.js';
import { assertAllowedIn } from '../../../core/access.js';
import { slashCommand } from '../../../core/command.js';
import { UserError } from '../../../core/errors.js';
import { formatDuration } from '../../../core/time.js';
import { success } from '../../../core/ui.js';
import { readDuration } from '../options.js';

const MAX_SECONDS = 6 * 60 * 60;

export default slashCommand({
  category: 'moderation',
  permissions: ['ManageChannels'],
  botPermissions: ['ManageChannels'],
  defer: 'private',
  data: new SlashCommandBuilder()
    .setName('slowmode')
    .setDescription('Limit how often members can write in a channel')
    .addStringOption((option) =>
      option
        .setName('duration')
        .setDescription('Time between messages, for example 10s. Leave out to turn off'),
    )
    .addChannelOption((option) =>
      option
        .setName('channel')
        .setDescription('This channel if left out')
        .addChannelTypes(
          ChannelType.GuildText,
          ChannelType.GuildForum,
          ChannelType.GuildVoice,
          ChannelType.PublicThread,
          ChannelType.PrivateThread,
        ),
    ),
  async execute({ moderation }, interaction) {
    const channel = interaction.options.getChannel('channel') ?? interaction.channel;
    if (!channel || !('setRateLimitPerUser' in channel)) {
      throw new UserError('That kind of channel has no slowmode.');
    }
    assertAllowedIn(channel, interaction.member, ['ViewChannel', 'ManageChannels']);
    const seconds = Math.round((readDuration(interaction, false) ?? 0) / 1000);
    if (seconds > MAX_SECONDS) throw new UserError('Slowmode can be up to 6 hours.');
    const before = channel.rateLimitPerUser ?? 0;
    const record = await moderation.runCase(
      {
        guildId: interaction.guildId,
        type: 'SLOWMODE',
        source: 'COMMAND',
        targetId: channel.id,
        moderatorId: interaction.user.id,
        reason: seconds ? `Slowmode set to ${formatDuration(seconds)}` : 'Slowmode turned off',
        details: { fromSeconds: before, toSeconds: seconds },
      },
      async (auditReason) => {
        await channel.setRateLimitPerUser(seconds, auditReason);
      },
    );
    await interaction.editReply({
      embeds: [success(record.reason, `<#${channel.id}>`).setFooter({ text: `Case #${record.number}` })],
    });
  },
});
