import { SlashCommandBuilder } from 'discord.js';
import { slashCommand } from '../../../core/command.js';
import { UserError } from '../../../core/errors.js';
import { confirm, success } from '../../../core/ui.js';

export default slashCommand({
  category: 'moderation',
  permissions: ['ManageMessages'],
  botPermissions: ['ManageMessages', 'ReadMessageHistory'],
  defer: 'private',
  data: new SlashCommandBuilder()
    .setName('purge')
    .setDescription('Delete recent messages in this channel. Pinned messages stay')
    .addIntegerOption((option) =>
      option
        .setName('count')
        .setDescription('How many messages at most')
        .setMinValue(1)
        .setMaxValue(500)
        .setRequired(true),
    )
    .addStringOption((option) =>
      option
        .setName('reason')
        .setDescription('Why. Stored with the case')
        .setMaxLength(400)
        .setRequired(true),
    )
    .addUserOption((option) => option.setName('from').setDescription('Only messages from this person'))
    .addStringOption((option) =>
      option.setName('contains').setDescription('Only messages with this text').setMaxLength(100),
    )
    .addBooleanOption((option) => option.setName('bots-only').setDescription('Only messages from bots')),
  async execute({ moderation }, interaction) {
    const { channel, options } = interaction;
    if (!channel) throw new UserError('I cannot see this channel.');
    const count = options.getInteger('count', true);
    const from = options.getUser('from');
    const contains = options.getString('contains');
    const botsOnly = options.getBoolean('bots-only') ?? false;
    const filters = [
      ...(from ? [`from <@${from.id}>`] : []),
      ...(contains ? [`that contain "${contains}"`] : []),
      ...(botsOnly ? ['from bots'] : []),
    ].join(' ');
    const confirmed = await confirm(interaction, {
      title: `Delete up to ${count} messages?`,
      description: `The most recent messages in <#${channel.id}> ${filters}. This cannot be undone.`,
      confirmLabel: 'Delete',
    });
    if (!confirmed) return;

    let deleted = 0;
    const record = await moderation.runCase(
      {
        guildId: interaction.guildId,
        type: 'PURGE',
        source: 'COMMAND',
        targetId: channel.id,
        moderatorId: interaction.user.id,
        reason: options.getString('reason', true),
        details: { requested: count, from: from ? `<@${from.id}>` : null, botsOnly },
      },
      async () => {
        deleted = await moderation.purge(channel, {
          limit: count,
          botsOnly,
          ...(from && { userId: from.id }),
          ...(contains && { contains }),
        });
        return { deleted };
      },
    );
    await interaction.editReply({
      embeds: [
        success(
          `Deleted ${deleted} message${deleted === 1 ? '' : 's'}`,
          deleted < count ? 'Discord does not let bots bulk delete messages older than 14 days.' : undefined,
        ).setFooter({ text: `Case #${record.number}` }),
      ],
    });
  },
});
