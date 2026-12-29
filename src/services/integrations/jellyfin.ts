import { z } from 'zod';
import type { ServiceAccess } from '../../config/env.js';
import { HttpClient, type HttpClientOptions } from './http-client.js';

const optional = <T extends z.ZodType>(type: T) => type.nullish().transform((value) => value ?? null);

const media = z.object({
  Id: z.string(),
  Name: optional(z.string()),
  Type: z.string(),
  SeriesName: optional(z.string()),
  ParentIndexNumber: optional(z.number()),
  IndexNumber: optional(z.number()),
  ProductionYear: optional(z.number()),
  RunTimeTicks: optional(z.number()),
  DateCreated: optional(z.string()),
  LocationType: optional(z.string()),
  ProviderIds: optional(z.record(z.string(), z.string().nullable())),
});

const sessions = z.array(
  z.object({
    UserId: optional(z.string()),
    NowPlayingItem: optional(media),
    PlayState: optional(z.object({ PositionTicks: optional(z.number()), IsPaused: optional(z.boolean()) })),
  }),
);
const items = z.object({ Items: z.array(media) });
const quickConnect = z.object({ Secret: z.string(), Code: z.string(), Authenticated: z.boolean() });
const signedIn = z.object({ AccessToken: z.string(), User: z.object({ Id: z.string(), Name: z.string() }) });

export interface Media {
  id: string;
  kind: string;
  /** The film, or the episode without its series. */
  title: string;
  series: string | null;
  season: number | null;
  episode: number | null;
  year: number | null;
  seconds: number | null;
  addedAt: Date | null;
  /** A public page about it. Jellyfin itself may be unreachable for the reader. */
  imdbId: string | null;
}

export interface Playing {
  jellyfinId: string | null;
  media: Media;
  position: number;
  paused: boolean;
}

const seconds = (ticks: number): number => Math.round(ticks / 10_000_000);

const toMedia = (item: z.infer<typeof media>): Media => ({
  id: item.Id,
  kind: item.Type,
  title: item.Name ?? 'Untitled',
  series: item.SeriesName,
  season: item.ParentIndexNumber,
  episode: item.IndexNumber,
  year: item.ProductionYear,
  seconds: item.RunTimeTicks === null ? null : seconds(item.RunTimeTicks),
  addedAt: item.DateCreated ? new Date(item.DateCreated) : null,
  imdbId: item.ProviderIds?.Imdb ?? null,
});

/** The header Jellyfin identifies clients by. Without a token it only opens the sign-in endpoints. */
const authorization = (deviceId: string, token?: string): { authorization: string } => ({
  authorization: `MediaBrowser Client="Discord bot", Device="Discord", DeviceId="${deviceId}", Version="2"${token ? `, Token="${token}"` : ''}`,
});

export class JellyfinClient {
  private readonly http: HttpClient;

  constructor(http: Pick<HttpClientOptions, 'logger' | 'baseDelayMs'>, { url, key }: ServiceAccess) {
    this.http = new HttpClient({
      ...http,
      service: 'Jellyfin',
      baseUrl: url,
      timeoutMs: 15_000,
      headers: authorization('discord-bot', key),
    });
  }

  async playing(): Promise<Playing[]> {
    const found = await this.http.get('/Sessions', { activeWithinSeconds: 960 }, sessions);
    return found.flatMap(({ UserId, NowPlayingItem, PlayState }) =>
      NowPlayingItem
        ? [
            {
              jellyfinId: UserId,
              media: toMedia(NowPlayingItem),
              position: seconds(PlayState?.PositionTicks ?? 0),
              paused: PlayState?.IsPaused ?? false,
            },
          ]
        : [],
    );
  }

  /** Films and episodes, the newest first. */
  async newest(limit: number): Promise<Media[]> {
    const { Items } = await this.http.get(
      '/Items',
      {
        recursive: 'true',
        includeItemTypes: 'Movie,Episode',
        sortBy: 'DateCreated',
        sortOrder: 'Descending',
        fields: 'DateCreated,ProviderIds',
        limit,
      },
      items,
    );
    // Virtual items are episodes that are known, but not in the library.
    return Items.filter(({ LocationType }) => LocationType !== 'Virtual').map(toMedia);
  }

  /** Starts a sign-in that the person approves inside Jellyfin, so the bot never sees a password. */
  async startQuickConnect(deviceId: string): Promise<{ secret: string; code: string }> {
    const { Secret, Code } = await this.http.post(
      '/QuickConnect/Initiate',
      { headers: authorization(deviceId) },
      quickConnect,
    );
    return { secret: Secret, code: Code };
  }

  /** Who approved the sign-in, or null while nobody has. */
  async finishQuickConnect(
    deviceId: string,
    secret: string,
  ): Promise<{ jellyfinId: string; name: string } | null> {
    const { Authenticated } = await this.http.get('/QuickConnect/Connect', { secret }, quickConnect);
    if (!Authenticated) return null;
    const { AccessToken, User } = await this.http.post(
      '/Users/AuthenticateWithQuickConnect',
      { body: { Secret: secret }, headers: authorization(deviceId) },
      signedIn,
    );
    // The bot only wanted to know who it is. If this fails, an unused session stays in the dashboard.
    await this.http
      .post('/Sessions/Logout', { headers: authorization(deviceId, AccessToken) }, z.unknown())
      .catch(() => undefined);
    return { jellyfinId: User.Id, name: User.Name };
  }
}
