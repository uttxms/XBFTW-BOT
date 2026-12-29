import { SlashCommandBuilder } from 'discord.js';
import type { AppContext } from '../../../app.js';
import { LOG_CATEGORIES } from '../../../config/settings.js';
import { BOT_PERMISSIONS, INTENTS } from '../../../core/client.js';
import { slashCommand, subcommands } from '../../../core/command.js';
import { DAY_MS, formatDuration } from '../../../core/time.js';
import { embed, truncate } from '../../../core/ui.js';

async function databaseLatency({ db }: AppContext): Promise<number> {
  const start = performance.now();
  await db.$queryRaw`SELECT 1`;
  return Math.round(performance.now() - start);
}

export default slashCommand({
  category: 'owner',
  ownerOnly: true,
  defer: 'private',
  data: new SlashCommandBuilder()
    .setName('owner')
    .setDescription('Check on the bot itself')
    .addSubcommand((sub) => sub.setName('health').setDescription('Connections, memory and write queues'))
    .addSubcommand((sub) => sub.setName('servers').setDescription('Servers the bot is in'))
    .addSubcommand((sub) =>
      sub.setName('config').setDescription('Settings and missing permissions per server'),
    )
    .addSubcommand((sub) => sub.setName('errors').setDescription('Errors in the last 7 days'))
    .addSubcommand((sub) => sub.setName('usage').setDescription('Command usage and stored data')),
  execute: subcommands({
    async health(ctx, interaction) {
      const { client, buffers, sessions } = ctx;
      const [{ size } = { size: 'unknown' }] = await ctx.db.$queryRaw<
        Array<{ size: string }>
      >`SELECT pg_size_pretty(pg_database_size(current_database())) AS size`;
      const queues = buffers.map(
        ({ name, size: waiting, dropped }) => `${name}: ${waiting} waiting, ${dropped} lost since start`,
      );
      const lost = buffers.some(({ dropped }) => dropped > 0);
      await interaction.editReply({
        embeds: [
          embed(lost ? 'warning' : 'success', 'Bot health').addFields(
            { name: 'Uptime', value: formatDuration(process.uptime()), inline: true },
            { name: 'Discord latency', value: `${Math.max(0, Math.round(client.ws.ping))} ms`, inline: true },
            { name: 'Database latency', value: `${await databaseLatency(ctx)} ms`, inline: true },
            {
              name: 'Memory',
              value: `${Math.round(process.memoryUsage().rss / 1024 / 1024)} MB`,
              inline: true,
            },
            { name: 'Database size', value: size, inline: true },
            { name: 'Open sessions', value: String(sessions.openCount), inline: true },
            { name: 'Write queues', value: queues.join('\n') },
          ),
        ],
      });
    },
    async servers({ client, policy }, interaction) {
      const present = client.guilds.cache.map((guild) => {
        const status = policy.isAuthorized(guild.id)
          ? '🟢 authorized'
          : '🔴 ignored, not in AUTHORIZED_GUILD_IDS';
        return `**${guild.name}** (\`${guild.id}\`)\n${guild.memberCount} members, owner <@${guild.ownerId}>\n${status}`;
      });
      const absent = [...policy.guildIds]
        .filter((id) => !client.guilds.cache.has(id))
        .map((id) => `\`${id}\` is authorized, but I am not in it`);
      await interaction.editReply({
        embeds: [embed('info', 'Servers', [...present, ...absent].join('\n\n'))],
      });
    },
    async config({ client, policy, settings }, interaction) {
      const view = embed('info', 'Configuration', `${INTENTS.length} gateway intents enabled.`);
      for (const guild of client.guilds.cache.values()) {
        if (!policy.isAuthorized(guild.id)) continue;
        const { logging, moderation, onboarding, privacy } = settings.get(guild.id);
        const missing = guild.members.me?.permissions.missing(BOT_PERMISSIONS) ?? BOT_PERMISSIONS;
        view.addFields({
          name: guild.name,
          value: [
            `Recording ${LOG_CATEGORIES.length - logging.disabledCategories.length} of ${LOG_CATEGORIES.length} categories`,
            `Log channel: ${logging.defaultChannelId ? 'set' : '**not set**'}`,
            `Privacy notice: ${privacy.noticeMessageId ? 'posted' : '**not posted**'}`,
            `Anti-spam: ${moderation.antiSpam.enabled ? 'on' : 'off'}, verification: ${onboarding.verification.enabled ? 'on' : 'off'}`,
            `Missing permissions: ${missing.length > 0 ? `**${missing.join(', ')}**` : 'none'}`,
          ].join('\n'),
        });
      }
      await interaction.editReply({ embeds: [view] });
    },
    async errors({ db }, interaction) {
      const groups = await db.errorRecord.groupBy({
        by: ['source', 'message'],
        where: { occurredAt: { gte: new Date(Date.now() - 7 * DAY_MS) } },
        _count: true,
        _max: { occurredAt: true },
        orderBy: { _count: { source: 'desc' } },
        take: 10,
      });
      const lines = groups.map(
        ({ source, message, _count, _max }) =>
          `**${_count}×** \`${source}\`, last <t:${Math.floor((_max.occurredAt?.getTime() ?? 0) / 1000)}:R>\n${truncate(message, 200)}`,
      );
      await interaction.editReply({
        embeds: [
          lines.length > 0
            ? embed(
                'warning',
                'Errors in the last 7 days',
                `${lines.join('\n\n')}\n\nStack traces are in the logs.`,
              )
            : embed('success', 'No errors in the last 7 days'),
        ],
      });
    },
    async usage({ db }, interaction) {
      const since = new Date(Date.now() - 30 * DAY_MS);
      const [commands, messages, events, voice] = await Promise.all([
        db.$queryRaw<Array<{ command: string; uses: number; failures: number }>>`
          SELECT data->>'command' AS command, COUNT(*)::int AS uses,
                 (COUNT(*) FILTER (WHERE data->>'outcome' = 'failed'))::int AS failures
          FROM event_log WHERE type = 'command.use' AND occurred_at >= ${since}
          GROUP BY 1 ORDER BY uses DESC LIMIT 15`,
        db.message.count(),
        db.eventLog.count(),
        db.dailyUserStat.aggregate({ _sum: { voiceSeconds: true } }),
      ]);
      await interaction.editReply({
        embeds: [
          embed('info', 'Usage across all servers').addFields(
            {
              name: 'Commands in the last 30 days',
              value:
                commands
                  .map(
                    ({ command, uses, failures }) =>
                      `/${command}: ${uses}${failures ? ` (${failures} failed)` : ''}`,
                  )
                  .join('\n') || 'None recorded',
            },
            { name: 'Messages stored', value: messages.toLocaleString('en-US'), inline: true },
            { name: 'Events stored', value: events.toLocaleString('en-US'), inline: true },
            { name: 'Voice time', value: formatDuration(voice._sum.voiceSeconds ?? 0), inline: true },
          ),
        ],
      });
    },
  }),
});
