import { z } from 'zod';
import type { ServiceAccess } from '../../config/env.js';
import { HttpClient, type HttpClientOptions } from './http-client.js';

const history = z.object({
  pages: z.coerce.number(),
  results: z.array(
    z.object({
      Id: z.coerce.string(),
      NowPlayingItemName: z.string().nullish(),
      SeriesName: z.string().nullish(),
      /** Seconds. PostgreSQL sends large integers as text. */
      PlaybackDuration: z.coerce.number(),
      ActivityDateInserted: z.coerce.date(),
    }),
  ),
});

export interface Play {
  id: string;
  title: string;
  series: string | null;
  seconds: number;
  playedAt: Date;
}

const PAGE_SIZE = 200;

/** Jellystat keeps the watch history that Jellyfin itself does not. */
export class JellystatClient {
  private readonly http: HttpClient;

  constructor(http: Pick<HttpClientOptions, 'logger' | 'baseDelayMs'>, { url, key }: ServiceAccess) {
    this.http = new HttpClient({
      ...http,
      service: 'Jellystat',
      baseUrl: url,
      timeoutMs: 15_000,
      headers: { 'x-api-token': key },
    });
  }

  /** What someone watched since a moment, one page at a time, the newest first. */
  async *plays(jellyfinId: string, since: Date): AsyncGenerator<Play[]> {
    for (let page = 1; ; page++) {
      const { pages, results } = await this.http.post(
        '/api/getUserHistory',
        {
          query: { size: PAGE_SIZE, page, sort: 'ActivityDateInserted', desc: 'true' },
          body: { userid: jellyfinId },
        },
        history,
      );
      const recent = results.filter(({ ActivityDateInserted }) => ActivityDateInserted >= since);
      yield recent.map((row) => ({
        id: row.Id,
        title: row.NowPlayingItemName ?? 'Untitled',
        series: row.SeriesName ?? null,
        seconds: Math.max(0, Math.round(row.PlaybackDuration)),
        playedAt: row.ActivityDateInserted,
      }));
      if (page >= pages || recent.length < results.length || results.length === 0) return;
    }
  }
}
