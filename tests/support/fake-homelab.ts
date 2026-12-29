import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Json } from './fake-discord.js';

export const ALICE_ON_JELLYFIN = 'a11ce000000000000000000000000001';
export const STRANGER_ON_JELLYFIN = '57a46e00000000000000000000000002';
const API_KEY = 'jellyfin-key';
const STATS_KEY = 'jellystat-key';
const GATUS_TOKEN = 'gatus-token';

interface Request {
  path: string;
  query: URLSearchParams;
  body: Json;
  headers: IncomingMessage['headers'];
}

/** Gatus, Jellyfin and Jellystat as far as the bot uses them. Each lives below a path of one server. */
export class FakeHomelab {
  private readonly server: Server;
  /** What answers with an error, by the first part of the path. */
  readonly broken = new Set<string>();
  readonly checkIns: string[] = [];
  readonly historyRequests: number[] = [];

  services: Array<{ group: string; name: string; up: boolean | null; uptime: number }> = [];
  sessions: Json[] = [];
  library: Json[] = [];
  plays: Array<{ id: string; user: string; title: string; series?: string; seconds: number; at: number }> =
    [];
  quickConnect = true;
  /** The account that approves every code, or null while nobody does. */
  approvedBy: { Id: string; Name: string } | null = null;
  openSessions = 0;

  private constructor() {
    this.server = createServer((message, response) => {
      const chunks: Buffer[] = [];
      message.on('data', (chunk: Buffer) => chunks.push(chunk));
      message.on('end', () => {
        const url = new URL(message.url ?? '/', 'http://localhost');
        const [, service = '', ...rest] = url.pathname.split('/');
        const text = Buffer.concat(chunks).toString();
        const [status, body] = this.broken.has(service)
          ? [503, null]
          : this.route(service, `${message.method} /${rest.join('/')}`, {
              path: url.pathname,
              query: url.searchParams,
              body: text ? (JSON.parse(text) as Json) : {},
              headers: message.headers,
            });
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(body === null ? '' : JSON.stringify(body));
      });
    });
  }

  static async start(): Promise<FakeHomelab> {
    const homelab = new FakeHomelab();
    await new Promise<void>((resolve) => homelab.server.listen(0, '127.0.0.1', resolve));
    return homelab;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }

  get env(): Record<string, string> {
    const url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return {
      GATUS_URL: `${url}/gatus`,
      GATUS_TOKEN,
      GATUS_GROUPS: 'media, Apps',
      JELLYFIN_URL: `${url}/jellyfin/`,
      JELLYFIN_API_KEY: API_KEY,
      JELLYSTAT_URL: `${url}/jellystat`,
      JELLYSTAT_API_KEY: STATS_KEY,
    };
  }

  private route(service: string, call: string, request: Request): [number, unknown] {
    if (service === 'gatus') return this.gatus(call, request);
    if (service === 'jellyfin') return this.jellyfin(call, request);
    if (service === 'jellystat') return this.jellystat(call, request);
    return [404, null];
  }

  private gatus(call: string, { query, headers }: Request): [number, unknown] {
    const keyOf = ({ group, name }: { group: string; name: string }) => `${group}_${name}`.toLowerCase();
    if (call === 'GET /api/v1/endpoints/statuses') {
      return [
        200,
        this.services.map((service) => ({
          key: keyOf(service),
          name: service.name,
          group: service.group,
          results:
            service.up === null ? null : [{ success: service.up, hostname: 'secret-host', duration: 1 }],
        })),
      ];
    }
    const uptime = /^GET \/api\/v1\/endpoints\/([^/]+)\/uptimes\/(24h|7d|30d)$/.exec(call);
    if (uptime) {
      const found = this.services.find((service) => keyOf(service) === uptime[1]);
      return found && found.uptime >= 0 ? [200, found.uptime] : [404, null];
    }
    const checkIn = /^POST \/api\/v1\/endpoints\/([^/]+)\/external$/.exec(call);
    if (checkIn && query.get('success') === 'true') {
      if (headers.authorization !== `Bearer ${GATUS_TOKEN}`) return [401, null];
      this.checkIns.push(checkIn[1]!);
      return [200, null];
    }
    return [404, null];
  }

  private jellyfin(call: string, { query, body, headers }: Request): [number, unknown] {
    const token = /Token="([^"]+)"/.exec(headers.authorization ?? '')?.[1];
    if (!headers.authorization?.startsWith('MediaBrowser Client=')) return [401, null];
    switch (call) {
      case 'POST /QuickConnect/Initiate':
        return this.quickConnect
          ? [200, { Secret: 'secret', Code: '123456', Authenticated: false }]
          : [401, null];
      case 'GET /QuickConnect/Connect':
        return query.get('secret') === 'secret'
          ? [200, { Secret: 'secret', Code: '123456', Authenticated: this.approvedBy !== null }]
          : [404, null];
      case 'POST /Users/AuthenticateWithQuickConnect':
        if (body.Secret !== 'secret' || !this.approvedBy) return [401, null];
        this.openSessions++;
        return [200, { AccessToken: 'member-token', User: this.approvedBy }];
      case 'POST /Sessions/Logout':
        if (token !== 'member-token') return [401, null];
        this.openSessions--;
        return [204, null];
    }
    if (token !== API_KEY) return [401, null];
    if (call === 'GET /Sessions') return [200, this.sessions];
    if (call === 'GET /Items') return [200, { Items: this.library.slice(0, Number(query.get('limit'))) }];
    return [404, null];
  }

  private jellystat(call: string, { query, body, headers }: Request): [number, unknown] {
    if (headers['x-api-token'] !== STATS_KEY) return [403, null];
    if (call !== 'POST /api/getUserHistory') return [404, null];
    const [size, page] = [Number(query.get('size')), Number(query.get('page'))];
    this.historyRequests.push(page);
    const rows = this.plays.filter(({ user }) => user === body.userid).sort((a, b) => b.at - a.at);
    return [
      200,
      {
        current_page: page,
        pages: Math.ceil(rows.length / size),
        size,
        results: rows.slice((page - 1) * size, page * size).map((row) => ({
          Id: row.id,
          NowPlayingItemName: row.title,
          SeriesName: row.series ?? null,
          // PostgreSQL's bigint arrives as text.
          PlaybackDuration: String(row.seconds),
          ActivityDateInserted: new Date(row.at).toISOString(),
        })),
      },
    ];
  }
}
