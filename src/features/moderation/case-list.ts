import type { AppContext } from '../../app.js';
import { embed, pageButtons } from '../../core/ui.js';
import { caseLine } from './options.js';

const PAGE_SIZE = 8;

/** A page of cases, for one person or for the whole server. */
export async function renderCases(ctx: AppContext, guildId: string, targetId: string | null, page: number) {
  const { cases, total } = await ctx.cases.list(guildId, targetId ? { targetId } : {}, page, PAGE_SIZE);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const view = embed(
    'info',
    'Moderation cases',
    [
      ...(targetId ? [`Cases for <@${targetId}>\n`] : []),
      cases.length > 0 ? cases.map(caseLine).join('\n\n') : 'No cases yet.',
    ].join('\n'),
  ).setFooter({ text: `${total} in total. Page ${page + 1} of ${pages}` });
  return {
    embeds: [view],
    components: pages > 1 ? [pageButtons(page, pages, (to) => `cases:${targetId ?? 'all'}:${to}`)] : [],
  };
}
