import { escapeMarkdown, SlashCommandBuilder } from 'discord.js';
import { slashCommand } from '../../../core/command.js';
import { DAY_MS, dayKey, formatDuration } from '../../../core/time.js';
import { embed } from '../../../core/ui.js';
import { coverageNote, number } from '../views.js';

const ranked = (rows: Array<{ name: string; seconds: number }>): string =>
  rows
    .map(
      ({ name, seconds }, index) => `${index + 1}. ${escapeMarkdown(name)}: **${formatDuration(seconds)}**`,
    )
    .join('\n');

export default slashCommand({
  category: 'analytics',
  cooldown: 10,
  defer: 'public',
  data: new SlashCommandBuilder()
    .setName('wrapped')
    .setDescription('Look back at a year of messages, calls, games and films')
    .addUserOption((option) => option.setName('member').setDescription('You if left out'))
    .addIntegerOption((option) =>
      option
        .setName('year')
        .setDescription('This year if left out, or last year during January')
        .setMinValue(2015)
        .setMaxValue(2100),
    ),
  async execute({ db, settings, stats }, interaction) {
    const { guildId } = interaction;
    const user = interaction.options.getUser('member') ?? interaction.user;
    const { timezone } = settings.get(guildId);
    // In January people want to see the year that just ended.
    const year =
      interaction.options.getInteger('year') ??
      Number(dayKey(Date.now() - 31 * DAY_MS, timezone).slice(0, 4));
    const [recap, member] = await Promise.all([
      stats.year(guildId, user.id, year),
      db.member.findUnique({ where: { guildId_userId: { guildId, userId: user.id } } }),
    ]);
    const { totals, games, watched, watchedSeconds, busiest, coverage } = recap;
    const view = embed('info', `${member?.displayName ?? user.username}: ${year} wrapped`).setThumbnail(
      user.displayAvatarURL(),
    );
    if (totals.activeDays === 0 && games.length === 0 && watchedSeconds === 0) {
      view.setDescription(`Nothing was recorded in ${year}.\n\n${coverageNote(coverage)}`);
      await interaction.editReply({ embeds: [view] });
      return;
    }
    view.setDescription(coverageNote(coverage)).addFields(
      { name: 'Messages', value: `**${number(totals.messages)}** sent`, inline: true },
      { name: 'Voice', value: `**${formatDuration(totals.voiceSeconds)}** in calls`, inline: true },
      {
        name: 'Active',
        value: `on **${totals.activeDays}** day${totals.activeDays === 1 ? '' : 's'}`,
        inline: true,
      },
    );
    if (busiest) {
      view.addFields({
        name: 'Most messages in a day',
        value: `**${number(busiest.messages)}** on ${busiest.day}`,
      });
    }
    if (games.length > 0) view.addFields({ name: 'Top games', value: ranked(games) });
    if (watched.length > 0) {
      view.addFields({
        name: `Watched on Jellyfin: ${formatDuration(watchedSeconds)}`,
        value: ranked(watched),
      });
    }
    await interaction.editReply({ embeds: [view] });
  },
});
