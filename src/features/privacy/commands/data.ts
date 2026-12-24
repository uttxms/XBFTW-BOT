import { ChannelType, SlashCommandBuilder } from 'discord.js';
import { slashCommand, subcommands } from '../../../core/command.js';
import { UserError } from '../../../core/errors.js';
import { DAY_MS } from '../../../core/time.js';
import { confirm, success } from '../../../core/ui.js';
import { privacyNotice } from '../notice.js';

const count = (rows: number): string => `${rows.toLocaleString('en-US')} records changed.`;

export default slashCommand({
  category: 'privacy',
  permissions: ['Administrator'],
  defer: 'private',
  data: new SlashCommandBuilder()
    .setName('data')
    .setDescription('Delete stored data and inform members')
    .addSubcommand((sub) =>
      sub
        .setName('post-notice')
        .setDescription('Post and pin a notice about what the bot records')
        .addChannelOption((option) =>
          option
            .setName('channel')
            .setDescription('Where')
            .setRequired(true)
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('allow-opt-out')
        .setDescription('Choose whether members can opt out of activity recording')
        .addBooleanOption((option) => option.setName('allowed').setDescription('Allowed?').setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('delete-member')
        .setDescription('Delete the stored activity of one person')
        .addUserOption((option) => option.setName('user').setDescription('Who').setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('delete-content')
        .setDescription('Delete stored message text. Counts stay')
        .addChannelOption((option) => option.setName('channel').setDescription('Only from this channel'))
        .addIntegerOption((option) =>
          option
            .setName('older-than-days')
            .setDescription('Only messages older than this')
            .setMinValue(1)
            .setMaxValue(3650),
        ),
    ),
  execute: subcommands({
    async 'post-notice'({ settings }, interaction) {
      const { guildId, guild, user } = interaction;
      const channel = guild.channels.cache.get(interaction.options.getChannel('channel', true).id);
      if (!channel?.isSendable()) throw new UserError('I cannot write in that channel.');
      const current = settings.get(guildId);
      const message = await channel.send({ embeds: [privacyNotice(current)] });
      const pinned = await message.pin('Privacy notice').then(
        () => true,
        () => false,
      );
      const { noticeChannelId, noticeMessageId } = current.privacy;
      const old = noticeChannelId ? guild.channels.cache.get(noticeChannelId) : undefined;
      if (noticeMessageId && old?.isTextBased()) {
        await old.messages.delete(noticeMessageId).catch(() => undefined);
      }
      await settings.update(guildId, user.id, `Privacy notice posted in <#${channel.id}>`, ({ privacy }) => {
        privacy.noticeChannelId = channel.id;
        privacy.noticeMessageId = message.id;
      });
      await interaction.editReply({
        embeds: [
          success(
            'Notice posted',
            `${message.url}\n${pinned ? 'It is pinned.' : 'I could not pin it. I need the Pin Messages permission for that.'}\n` +
              'Post it again after you change what is recorded.',
          ),
        ],
      });
    },
    async 'allow-opt-out'({ settings }, interaction) {
      const allowed = interaction.options.getBoolean('allowed', true);
      await settings.update(
        interaction.guildId,
        interaction.user.id,
        `Opting out: ${allowed ? 'allowed' : 'not allowed'}`,
        ({ privacy }) => {
          privacy.allowOptOut = allowed;
        },
      );
      await interaction.editReply({
        embeds: [
          success(
            `Members ${allowed ? 'can' : 'cannot'} opt out`,
            allowed ? undefined : 'People who opted out before stay opted out.',
          ),
        ],
      });
    },
    async 'delete-member'({ data }, interaction) {
      const target = interaction.options.getUser('user', true);
      const confirmed = await confirm(interaction, {
        title: `Delete the activity data of ${target.username}?`,
        description: 'Messages, events, sessions and totals are deleted for good. Moderation cases stay.',
        confirmLabel: 'Delete',
      });
      if (!confirmed) return;
      const rows = await data.deleteMember(interaction.guildId, target.id, interaction.user.id);
      await interaction.editReply({ embeds: [success('Data deleted', count(rows))] });
    },
    async 'delete-content'({ data }, interaction) {
      const channel = interaction.options.getChannel('channel');
      const age = interaction.options.getInteger('older-than-days');
      const confirmed = await confirm(interaction, {
        title: 'Delete stored message text?',
        description:
          `From ${channel ? `<#${channel.id}>` : 'every channel'}, ${age ? `older than ${age} days` : 'of any age'}. ` +
          'This cannot be undone. The messages in Discord are not touched.',
        confirmLabel: 'Delete',
      });
      if (!confirmed) return;
      const rows = await data.deleteContent(interaction.guildId, interaction.user.id, {
        ...(channel && { channelId: channel.id }),
        ...(age && { before: new Date(Date.now() - age * DAY_MS) }),
      });
      await interaction.editReply({ embeds: [success('Message text deleted', count(rows))] });
    },
  }),
});
