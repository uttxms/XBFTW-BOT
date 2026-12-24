import { SlashCommandBuilder } from 'discord.js';
import { LOG_CATEGORIES, type LogCategory } from '../../../config/settings.js';
import { slashCommand, subcommands } from '../../../core/command.js';
import { UserError } from '../../../core/errors.js';
import { embed, truncate } from '../../../core/ui.js';
import { renderLogs } from '../search.js';

export default slashCommand({
  category: 'analytics',
  permissions: ['ManageGuild'],
  defer: 'private',
  data: new SlashCommandBuilder()
    .setName('logs')
    .setDescription('Search what was recorded in this server')
    .addSubcommand((sub) =>
      sub
        .setName('search')
        .setDescription('Browse the event log, newest first')
        .addUserOption((option) => option.setName('member').setDescription('Events about or by this person'))
        .addChannelOption((option) => option.setName('channel').setDescription('Events in this channel'))
        .addStringOption((option) =>
          option
            .setName('category')
            .setDescription('Kind of event')
            .addChoices(...LOG_CATEGORIES.map((name) => ({ name, value: name }))),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('message')
        .setDescription('Show the stored versions of one message')
        .addStringOption((option) =>
          option.setName('message').setDescription('Message id or link').setRequired(true),
        ),
    ),
  execute: subcommands({
    async search(ctx, interaction) {
      const filter = {
        userId: interaction.options.getUser('member')?.id ?? null,
        channelId: interaction.options.getChannel('channel')?.id ?? null,
        category: interaction.options.getString('category') as LogCategory | null,
      };
      await interaction.editReply(await renderLogs(ctx, interaction.guildId, filter, 0));
    },
    async message({ db }, interaction) {
      const id = interaction.options.getString('message', true).match(/(\d{17,20})\/?$/)?.[1];
      if (!id) throw new UserError('Paste a message id or a message link.');
      const { guildId, member } = interaction;
      const message = await db.message.findFirst({ where: { id, guildId } });
      if (!message) throw new UserError('I have no record of that message.');
      // Stored content must not get around channel permissions.
      const channel =
        interaction.guild.channels.cache.get(message.channelId) ??
        (await interaction.guild.channels.fetch(message.channelId).catch(() => null));
      const visible = channel
        ? channel.permissionsFor(member).has(['ViewChannel', 'ReadMessageHistory'])
        : member.permissions.has('Administrator');
      if (!visible) throw new UserError('You cannot see the channel that message was in.');

      const revisions = await db.messageRevision.findMany({
        where: { messageId: id, guildId },
        orderBy: { editedAt: 'asc' },
        take: 10,
      });
      const at = (date: Date) => `<t:${Math.floor(date.getTime() / 1000)}:f>`;
      const text = (content: string | null) =>
        content === null ? '*not stored*' : truncate(content, 300) || '*no text*';
      await interaction.editReply({
        embeds: [
          embed(
            message.deletedAt ? 'danger' : 'info',
            'Stored message',
            [
              `<@${message.authorId}> in <#${message.channelId}>, ${at(message.createdAt)}`,
              ...(message.recovered ? ['Recovered after I was offline, so earlier edits are unknown.'] : []),
              ...revisions.map(
                (revision) => `**Before the edit at ${at(revision.editedAt)}**\n${text(revision.previous)}`,
              ),
              `**${revisions.length > 0 ? 'Latest version' : 'Content'}**\n${text(message.content)}`,
              ...(message.deletedAt ? [`**Deleted** ${at(message.deletedAt)}`] : []),
            ].join('\n\n'),
          ),
        ],
      });
    },
  }),
});
