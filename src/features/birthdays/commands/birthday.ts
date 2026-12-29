import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type SlashCommandUserOption,
} from 'discord.js';
import { missingPermissions } from '../../../core/access.js';
import { slashCommand, subcommands } from '../../../core/command.js';
import { UserError } from '../../../core/errors.js';
import { embed, success } from '../../../core/ui.js';
import { describeDate, longestMonth, MONTH_CHOICES } from '../birthday-service.js';

const LISTED = 25;

const memberOption = (option: SlashCommandUserOption) =>
  option.setName('member').setDescription('Someone else. You need Manage Server for this');

/** Whose birthday the command is about. Everyone may change their own, and admins that of others. */
function readTarget(interaction: ChatInputCommandInteraction<'cached'>) {
  const target = interaction.options.getUser('member') ?? interaction.user;
  const isSelf = target.id === interaction.user.id;
  if (!isSelf && missingPermissions(['ManageGuild'], interaction.memberPermissions).length > 0) {
    throw new UserError('You need **Manage Server** to change the birthday of someone else.');
  }
  return { target, isSelf };
}

export default slashCommand({
  category: 'general',
  defer: 'private',
  data: new SlashCommandBuilder()
    .setName('birthday')
    .setDescription('Get congratulated on your birthday')
    .addSubcommand((sub) =>
      sub
        .setName('set')
        .setDescription('Save a birthday. Everyone in this server can see it')
        .addIntegerOption((option) =>
          option
            .setName('month')
            .setDescription('Month')
            .setRequired(true)
            .addChoices(...MONTH_CHOICES),
        )
        .addIntegerOption((option) =>
          option.setName('day').setDescription('Day').setRequired(true).setMinValue(1).setMaxValue(31),
        )
        .addUserOption(memberOption),
    )
    .addSubcommand((sub) =>
      sub.setName('remove').setDescription('Delete a saved birthday').addUserOption(memberOption),
    )
    .addSubcommand((sub) => sub.setName('list').setDescription('Show whose birthday is next')),
  execute: subcommands({
    async set({ birthdays, settings }, interaction) {
      const { target, isSelf } = readTarget(interaction);
      if (target.bot) throw new UserError('Bots do not have birthdays.');
      if (!isSelf && !interaction.options.getMember('member')) {
        throw new UserError('That person is not in this server.');
      }
      const date = {
        month: interaction.options.getInteger('month', true),
        day: interaction.options.getInteger('day', true),
      };
      if (date.day > longestMonth(date.month)) throw new UserError(`${describeDate(date)} does not exist.`);
      await birthdays.save(interaction.guildId, target.id, date);
      const { channelId } = settings.get(interaction.guildId).birthdays;
      await interaction.editReply({
        embeds: [
          success(
            'Birthday saved',
            [
              `${isSelf ? 'Yours' : `<@${target.id}>`}: **${describeDate(date)}**`,
              channelId
                ? `I will post in <#${channelId}> on the day.`
                : 'No channel is chosen yet, so nothing will be posted. Someone with **Manage Server** can choose one with `/settings birthdays`.',
            ].join('\n'),
          ),
        ],
      });
    },
    async remove({ birthdays }, interaction) {
      const { target, isSelf } = readTarget(interaction);
      if (!(await birthdays.remove(interaction.guildId, target.id))) {
        throw new UserError(`No birthday is saved for ${isSelf ? 'you' : `<@${target.id}>`}.`);
      }
      await interaction.editReply({
        embeds: [success('Birthday removed', isSelf ? undefined : `<@${target.id}>`)],
      });
    },
    async list({ birthdays }, interaction) {
      const all = await birthdays.upcoming(interaction.guildId);
      const lines = all.slice(0, LISTED).map((row) => {
        const soon = row.isToday ? ' (today 🎉)' : row.isTomorrow ? ' (tomorrow)' : '';
        return `**${describeDate(row)}**: <@${row.userId}>${soon}`;
      });
      if (all.length > LISTED) lines.push(`and ${all.length - LISTED} more`);
      await interaction.editReply({
        embeds: [
          embed(
            'info',
            'Upcoming birthdays',
            lines.join('\n') || 'Nobody saved one yet. Add yours with `/birthday set`.',
          ),
        ],
      });
    },
  }),
});
