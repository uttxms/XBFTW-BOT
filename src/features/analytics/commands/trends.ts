import { SlashCommandBuilder } from 'discord.js';
import { slashCommand } from '../../../core/command.js';
import { formatDuration } from '../../../core/time.js';
import { embed } from '../../../core/ui.js';
import { PERIODS, type Period } from '../stats-service.js';
import { coverageNote, number, periodOption, sparkline } from '../views.js';

export default slashCommand({
  category: 'analytics',
  defer: 'public',
  data: new SlashCommandBuilder()
    .setName('trends')
    .setDescription('Show how active the server is over time')
    .addStringOption(periodOption),
  async execute({ stats }, interaction) {
    const { guildId } = interaction;
    const period = (interaction.options.getString('period') ?? 'week') as Period;
    const [series, channels, games, coverage] = await Promise.all([
      stats.trends(guildId, period),
      stats.topChannels(guildId, period, 5),
      stats.topGames(guildId, period, 5),
      stats.coverage(guildId, period),
    ]);
    const total = (key: 'messages' | 'voiceSeconds' | 'joins' | 'leaves') =>
      series.reduce((sum, point) => sum + point[key], 0);
    const line = (key: 'messages' | 'voiceSeconds' | 'activeMembers') =>
      `\`${sparkline(series.slice(-30).map((point) => point[key]))}\``;
    const peak = Math.max(0, ...series.map((point) => point.activeMembers));
    const unit = period === 'all' ? 'month' : 'day';

    const view = embed(
      'info',
      `Server activity: ${PERIODS[period].toLowerCase()}`,
      `One bar per ${unit}, from ${series[0]?.bucket} to ${series.at(-1)?.bucket}.\n${coverageNote(coverage)}`,
    ).addFields(
      { name: `Messages: ${number(total('messages'))}`, value: line('messages') },
      { name: `Voice time: ${formatDuration(total('voiceSeconds'))}`, value: line('voiceSeconds') },
      { name: `Active members: up to ${number(peak)} per ${unit}`, value: line('activeMembers') },
      { name: 'Members', value: `${number(total('joins'))} joined, ${number(total('leaves'))} left` },
    );
    if (channels.length > 0) {
      view.addFields({
        name: 'Busiest channels',
        value: channels.map(({ channelId, messages }) => `<#${channelId}>: ${number(messages)}`).join('\n'),
        inline: true,
      });
    }
    if (games.length > 0) {
      view.addFields({
        name: 'Most played',
        value: games.map(({ game, seconds }) => `${game}: ${formatDuration(seconds)}`).join('\n'),
        inline: true,
      });
    }
    await interaction.editReply({ embeds: [view] });
  },
});
