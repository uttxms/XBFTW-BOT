import { z } from 'zod';
import type { TtlCache } from './cache.js';
import { HttpClient, type HttpClientOptions } from './http-client.js';

const statuses = z.array(
  z.object({
    key: z.string(),
    name: z.string().default(''),
    group: z.string().default(''),
    results: z
      .array(z.object({ success: z.boolean() }))
      .nullish()
      .transform((results) => results ?? []),
  }),
);

export type UptimePeriod = '24h' | '7d' | '30d';

export type Service = {
  name: string;
  group: string;
  /** Null when Gatus has no result yet. */
  up: boolean | null;
  /** From 0 to 1. Null when Gatus did not say. */
  uptime: number | null;
};

/** Must match `external-endpoints` in the Gatus configuration. See the README. */
const CHECK_IN_KEY = 'xbftw-bot_bot';
/** Requests at the same time, so a long list does not flood a small server. */
const PARALLEL = 8;

/** Reads what Gatus found out, and tells it that the bot itself is alive. */
export class GatusClient {
  private readonly http: HttpClient;

  constructor(
    http: Pick<HttpClientOptions, 'logger' | 'baseDelayMs'>,
    private readonly cache: TtlCache,
    private readonly options: { url: string; token: string | undefined; groups: string[] },
  ) {
    this.http = new HttpClient({ ...http, service: 'Gatus', baseUrl: options.url });
  }

  async services(period: UptimePeriod): Promise<Service[]> {
    return this.cache.remember(`gatus:${period}`, { ttlMs: 60_000 }, async () => {
      // Results are ordered from old to new. One is enough to know the present.
      const all = await this.http.get('/api/v1/endpoints/statuses', { page: 1, pageSize: 1 }, statuses);
      const wanted = this.options.groups.map((name) => name.toLowerCase());
      const shown = all.filter(({ group }) => wanted.length === 0 || wanted.includes(group.toLowerCase()));
      const services: Service[] = [];
      for (let start = 0; start < shown.length; start += PARALLEL) {
        const batch = shown.slice(start, start + PARALLEL).map(async ({ key, name, group, results }) => ({
          name: name || key,
          group,
          up: results.at(-1)?.success ?? null,
          uptime: await this.uptime(key, period),
        }));
        services.push(...(await Promise.all(batch)));
      }
      return services;
    });
  }

  get checksIn(): boolean {
    return this.options.token !== undefined;
  }

  /** Gatus raises an alert when these stop coming. */
  async checkIn(): Promise<void> {
    if (!this.options.token) return;
    await this.http.post(
      `/api/v1/endpoints/${CHECK_IN_KEY}/external`,
      { query: { success: 'true' }, headers: { authorization: `Bearer ${this.options.token}` } },
      z.unknown(),
    );
  }

  /** One missing figure should not hide the rest. */
  private async uptime(key: string, period: UptimePeriod): Promise<number | null> {
    const path = `/api/v1/endpoints/${encodeURIComponent(key)}/uptimes/${period}`;
    return this.http.get(path, {}, z.number().min(0).max(1)).catch(() => null);
  }
}
