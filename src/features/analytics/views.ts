import type { SlashCommandStringOption, User } from 'discord.js';
import { ActionRowBuilder, StringSelectMenuBuilder } from 'discord.js';
import type { AppContext } from '../../app.js';
import { formatDuration } from '../../core/time.js';
import { embed, pageButtons } from '../../core/ui.js';
import {
  METRICS,
  PERIODS,
  TIMELESS_METRICS,
  type Coverage,
  type Metric,
  type Period,
} from './stats-service.js';

const PAGE_SIZE = 10;

export const periodOption = (option: SlashCommandStringOption) =>
  option
    .setName('period')
    .setDescription('Last 7 days if left out')
    .addChoices(...Object.entries(PERIODS).map(([value, name]) => ({ name, value })));

export const number = (value: number): string => value.toLocaleString('en-US');

const unix = (date: Date): number => Math.floor(date.getTime() / 1000);

/** Says what the numbers rest on. Shown under every report. */
export function coverageNote({ observingSince, missedSeconds }: Coverage): string {
  const missed = missedSeconds > 0 ? `, except ${formatDuration(missedSeconds)} while I was offline` : '';
  return `-# Observed by the bot since <t:${unix(observingSince)}:d>${missed}. Not Discord's own totals.`;
}

const formatValue = (metric: Metric, value: number): string => {
  if (metric === 'messages' || metric === 'reactions') return number(value);
  if (metric === 'streak') return `${value} day${value === 1 ? '' : 's'}`;
  return formatDuration(value);
};

export async function renderProfile({ db, stats }: AppContext, guildId: string, user: User, period: Period) {
  const [totals, games, streak, watched, member, coverage] = await Promise.all([
    stats.memberTotals(guildId, user.id, period),
    stats.topGames(guildId, period, 5, user.id),
    stats.streak(guildId, user.id),
    stats.watchSeconds(guildId, user.id, period),
    db.member.findUnique({ where: { guildId_userId: { guildId, userId: user.id } } }),
    stats.coverage(guildId, period),
  ]);
  const view = embed('info', `${member?.displayName ?? user.username}: ${PERIODS[period].toLowerCase()}`)
    .setThumbnail(user.displayAvatarURL())
    .setDescription(coverageNote(coverage))
    .addFields(
      {
        name: 'Messages',
        value:
          `**${number(totals.messages)}** sent\n${number(totals.replies)} replies\n` +
          `${number(totals.attachments)} attachments\n${number(totals.edits)} edits, ${number(totals.deletions)} deleted`,
        inline: true,
      },
      {
        name: 'Voice',
        value:
          `**${formatDuration(totals.voiceSeconds)}** in calls\n${formatDuration(totals.streamSeconds)} streaming\n` +
          `${formatDuration(totals.cameraSeconds)} on camera`,
        inline: true,
      },
      {
        name: 'Presence',
        value: `**${formatDuration(totals.onlineSeconds)}** online`,
        inline: true,
      },
      {
        name: 'Reactions',
        value: `${number(totals.reactionsGiven)} given\n${number(totals.reactionsReceived)} received`,
        inline: true,
      },
      {
        name: 'Streak',
        value: `**${streak.current}** days now\n${streak.longest} days at best`,
        inline: true,
      },
      {
        name: 'Member',
        value: [
          member?.joinedAt ? `Joined <t:${unix(member.joinedAt)}:R>` : 'Join date unknown',
          `Account from <t:${unix(user.createdAt)}:d>`,
        ].join('\n'),
        inline: true,
      },
    );
  if (games.length > 0) {
    view.addFields({
      name: 'Observed playtime',
      value: games.map(({ game, seconds }) => `${game}: **${formatDuration(seconds)}**`).join('\n'),
    });
  }
  if (watched !== null) {
    view.addFields({ name: 'Jellyfin', value: `**${formatDuration(watched)}** watched` });
  }
  return { embeds: [view], components: [periodMenu(`profile:${user.id}`, period)] };
}

export async function renderLeaderboard(
  { stats }: AppContext,
  guildId: string,
  metric: Metric,
  period: Period,
  page: number,
) {
  const timeless = TIMELESS_METRICS.has(metric);
  const [{ rows, total }, coverage] = await Promise.all([
    stats.leaderboard(guildId, metric, period, page * PAGE_SIZE, PAGE_SIZE),
    stats.coverage(guildId, timeless ? 'all' : period),
  ]);
  const lines = rows.map(
    ({ userId, value }, index) =>
      `**${page * PAGE_SIZE + index + 1}.** <@${userId}>: ${formatValue(metric, value)}`,
  );
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const note =
    metric === 'tenure'
      ? '-# From the join dates Discord reports.'
      : metric === 'watching'
        ? '-# From Jellystat, for members who used `/jellyfin link`.'
        : coverageNote(coverage);
  const view = embed(
    'info',
    timeless ? METRICS[metric] : `${METRICS[metric]}: ${PERIODS[period].toLowerCase()}`,
    `${lines.join('\n') || 'Nothing recorded for this period yet.'}\n\n${note}`,
  );
  if (pages > 1) view.setFooter({ text: `Page ${page + 1} of ${pages}` });
  return {
    embeds: [view],
    components: [
      ...(pages > 1 ? [pageButtons(page, pages, (to) => `board:${metric}:${period}:${to}`)] : []),
      ...(timeless ? [] : [periodMenu(`board:${metric}`, period)]),
    ],
  };
}

/** Sends `<id>:<period chosen>` handling back to the component that owns the id. */
function periodMenu(id: string, current: Period) {
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(id)
      .addOptions(
        Object.entries(PERIODS).map(([value, label]) => ({ value, label, default: value === current })),
      ),
  );
}

const BARS = '▁▂▃▄▅▆▇█';

/** One bar per value, relative to the highest. */
export function sparkline(values: number[]): string {
  const max = Math.max(...values, 1);
  return values.map((value) => BARS[Math.round((value / max) * (BARS.length - 1))]).join('');
}
