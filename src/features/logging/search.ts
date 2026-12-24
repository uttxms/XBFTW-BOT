import type { AppContext } from '../../app.js';
import type { LogCategory } from '../../config/settings.js';
import { embed, pageButtons, truncate } from '../../core/ui.js';
import { eventInfo, EVENTS, type EventType, type JsonObject } from '../../pipeline/events.js';
import { sentence, show } from './log-publisher.js';

const PAGE_SIZE = 8;

export interface LogFilter {
  userId: string | null;
  channelId: string | null;
  category: LogCategory | null;
}

export async function renderLogs({ db }: AppContext, guildId: string, filter: LogFilter, page: number) {
  const rows = await db.eventLog.findMany({
    where: {
      guildId,
      ...(filter.userId && { OR: [{ userId: filter.userId }, { actorId: filter.userId }] }),
      ...(filter.channelId && { channelId: filter.channelId }),
      ...(filter.category && { category: filter.category }),
    },
    orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
    skip: page * PAGE_SIZE,
    // One extra row tells whether there is a next page, without counting a large table.
    take: PAGE_SIZE + 1,
  });
  const entries = rows.slice(0, PAGE_SIZE).map((row) => {
    const label = row.type in EVENTS ? eventInfo(row.type as EventType).label : row.type;
    const where = row.channelId ? ` in <#${row.channelId}>` : '';
    const who = row.userId ? ` <@${row.userId}>` : '';
    const by = row.actorId && row.actorId !== row.userId ? ` by <@${row.actorId}>` : '';
    const details = Object.entries(row.data as JsonObject)
      .filter(([, value]) => value !== null)
      .map(([name, value]) => `${sentence(name)}: ${show(value)}`)
      .join('; ');
    return `<t:${Math.floor(row.occurredAt.getTime() / 1000)}:f> **${label}**${who}${where}${by}\n${truncate(details, 300)}`;
  });
  const pages = page + (rows.length > PAGE_SIZE ? 2 : 1);
  const id = [filter.userId ?? '', filter.channelId ?? '', filter.category ?? ''].join(':');
  return {
    embeds: [
      embed('info', 'Event log', entries.join('\n') || 'Nothing matches.').setFooter({
        text: `Page ${page + 1}`,
      }),
    ],
    components: pages > 1 ? [pageButtons(page, pages, (to) => `logs:${id}:${to}`)] : [],
  };
}
