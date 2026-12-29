import { z } from 'zod';
import type { TtlCache } from './cache.js';
import { HttpClient, type HttpClientOptions } from './http-client.js';

/**
 * Open-Meteo weather. Copy this file to add another API:
 *   1. Describe the parts of the response you use with zod.
 *   2. Create HttpClients with the base URL and key.
 *   3. Return small typed values, cached with TtlCache.
 *   4. Add the class to ./index.ts. Commands then find it at `ctx.integrations`.
 */

const places = z.object({
  results: z
    .array(
      z.object({
        name: z.string(),
        latitude: z.number(),
        longitude: z.number(),
        country: z.string().optional(),
        admin1: z.string().optional(),
      }),
    )
    // Left out of the response when nothing matches.
    .default([]),
});

const forecast = z.object({
  timezone: z.string(),
  current: z.object({
    temperature_2m: z.number(),
    apparent_temperature: z.number(),
    relative_humidity_2m: z.number(),
    wind_speed_10m: z.number(),
    weather_code: z.number(),
  }),
  daily: z.object({
    temperature_2m_max: z.array(z.number()).min(1),
    temperature_2m_min: z.array(z.number()).min(1),
    precipitation_probability_max: z.array(z.number().nullable()).min(1),
  }),
});

export type Place = { name: string; latitude: number; longitude: number };

export type Weather = {
  description: string;
  temperature: number;
  feelsLike: number;
  humidity: number;
  windKmh: number;
  high: number;
  low: number;
  rainChance: number | null;
  timezone: string;
};

/** WMO weather codes, by the highest code of each group. */
const CONDITIONS: Array<[number, string]> = [
  [0, 'Clear sky'],
  [2, 'Partly cloudy'],
  [3, 'Overcast'],
  [48, 'Fog'],
  [57, 'Drizzle'],
  [67, 'Rain'],
  [77, 'Snow'],
  [82, 'Rain showers'],
  [86, 'Snow showers'],
  [99, 'Thunderstorm'],
];

export class WeatherClient {
  private readonly geocoding: HttpClient;
  private readonly forecasts: HttpClient;

  constructor(
    http: Pick<HttpClientOptions, 'logger' | 'dispatcher' | 'baseDelayMs'>,
    private readonly cache: TtlCache,
    apiKey?: string,
  ) {
    // Free for non-commercial use without a key. Paying customers get their own host.
    const host = (name: string) => `https://${apiKey ? 'customer-' : ''}${name}.open-meteo.com`;
    const shared = { ...http, service: 'Open-Meteo', ...(apiKey && { query: { apikey: apiKey } }) };
    this.geocoding = new HttpClient({ ...shared, baseUrl: host('geocoding-api') });
    this.forecasts = new HttpClient({ ...shared, baseUrl: host('api') });
  }

  async findPlaces(name: string): Promise<Place[]> {
    const query = name.trim().toLowerCase();
    if (query.length < 2) return [];
    // Places do not move, so these are worth keeping in the database.
    return this.cache.remember(
      `weather:place:${query}`,
      { ttlMs: 30 * 86_400_000, persist: true },
      async () => {
        const { results } = await this.geocoding.get('/v1/search', { name: query, count: 10 }, places);
        return results.map(({ name, admin1, country, latitude, longitude }) => ({
          name: [name, admin1, country].filter(Boolean).join(', '),
          latitude,
          longitude,
        }));
      },
    );
  }

  async current({ latitude, longitude }: Place): Promise<Weather> {
    const key = `weather:now:${latitude.toFixed(2)}:${longitude.toFixed(2)}`;
    return this.cache.remember(key, { ttlMs: 10 * 60_000 }, async () => {
      const { current, daily, timezone } = await this.forecasts.get(
        '/v1/forecast',
        {
          latitude,
          longitude,
          current: 'temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code',
          daily: 'temperature_2m_max,temperature_2m_min,precipitation_probability_max',
          forecast_days: 1,
          timezone: 'auto',
        },
        forecast,
      );
      return {
        description: CONDITIONS.find(([code]) => current.weather_code <= code)?.[1] ?? 'Unknown',
        temperature: current.temperature_2m,
        feelsLike: current.apparent_temperature,
        humidity: current.relative_humidity_2m,
        windKmh: current.wind_speed_10m,
        high: daily.temperature_2m_max[0]!,
        low: daily.temperature_2m_min[0]!,
        rainChance: daily.precipitation_probability_max[0] ?? null,
        timezone,
      };
    });
  }
}
