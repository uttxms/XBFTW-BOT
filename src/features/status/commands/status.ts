import { escapeMarkdown, SlashCommandBuilder } from 'discord.js';
import { slashCommand } from '../../../core/command.js';
import { UserError } from '../../../core/errors.js';
import { embed } from '../../../core/ui.js';
import type { Service, UptimePeriod } from '../../../services/integrations/gatus.js';
import { ask } from '../../../services/integrations/http-client.js';

const PERIODS: Record<UptimePeriod, string> = {
  '24h': 'Last 24 hours',
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
};
const icon = ({ up }: Service): string => (up === null ? '⚪' : up ? '🟢' : '🔴');

/** Never rounds up to 100%, because that would hide an outage. */
export const percent = (uptime: number): string =>
  uptime === 1 ? '100%' : `${(Math.floor(uptime * 10_000) / 100).toFixed(2)}%`;

export default slashCommand({
  category: 'general',
  cooldown: 5,
  defer: 'public',
  data: new SlashCommandBuilder()
    .setName('status')
    .setDescription('Show which services are up')
    .addStringOption((option) =>
      option
        .setName('uptime')
        .setDescription('Last 7 days if left out')
        .addChoices(...Object.entries(PERIODS).map(([value, name]) => ({ name, value }))),
    ),
  async execute({ integrations: { gatus } }, interaction) {
    if (!gatus) throw new UserError('Server status is not set up. The bot owner has to add `GATUS_URL`.');
    const period = (interaction.options.getString('uptime') ?? '7d') as UptimePeriod;
    const services = await ask('Gatus', () => gatus.services(period));
    if (services.length === 0) throw new UserError('Gatus does not watch any service that I may show.');

    const down = services.filter(({ up }) => up === false);
    const groups = new Map<string, Service[]>();
    for (const service of services) {
      groups.set(service.group, [...(groups.get(service.group) ?? []), service]);
    }
    const sections = [...groups]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([group, members]) =>
        [
          ...(group ? [`**${escapeMarkdown(group)}**`] : []),
          ...members.map(
            (service) =>
              `${icon(service)} ${escapeMarkdown(service.name)}: ${service.uptime === null ? 'uptime unknown' : percent(service.uptime)}`,
          ),
        ].join('\n'),
      );
    const title =
      down.length > 0
        ? `${down.length} of ${services.length} services ${down.length === 1 ? 'is' : 'are'} down`
        : 'No service is down';
    // Long lists get cut at the end, so what is down comes first.
    const summary = down.map(({ name }) => `🔴 **${escapeMarkdown(name)}**`).join('\n');
    await interaction.editReply({
      embeds: [
        embed(
          down.length > 0 ? 'danger' : 'success',
          title,
          [summary, ...sections].filter(Boolean).join('\n\n'),
        )
          .setFooter({ text: `Uptime: ${PERIODS[period].toLowerCase()}` })
          .setTimestamp(),
      ],
    });
  },
});
