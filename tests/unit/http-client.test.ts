import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MockAgent } from 'undici';
import { z } from 'zod';
import type { Database } from '../../src/core/database.js';
import { createLogger } from '../../src/core/logger.js';
import { TtlCache } from '../../src/services/integrations/cache.js';
import { HttpClient, retryAfterMs } from '../../src/services/integrations/http-client.js';
import { WeatherClient } from '../../src/services/integrations/weather.js';

const logger = createLogger({ nodeEnv: 'test', logLevel: 'fatal' });
const schema = z.object({ ok: z.boolean() });
let agent: MockAgent;

beforeEach(() => {
  agent = new MockAgent();
  agent.disableNetConnect();
});
afterEach(() => agent.close());

describe('HttpClient', () => {
  const client = (options = {}) =>
    new HttpClient({
      service: 'Test',
      baseUrl: 'https://api.test',
      logger,
      dispatcher: agent,
      baseDelayMs: 1,
      ...options,
    });
  const reply = (status: number, body: unknown = {}, headers = {}) =>
    agent
      .get('https://api.test')
      .intercept({ path: '/thing?q=1' })
      .reply(status, body as object, { headers });

  it('sends the key and returns validated data', async () => {
    agent
      .get('https://api.test')
      .intercept({ path: '/thing?q=1&key=secret', headers: { authorization: 'Bearer secret' } })
      .reply(200, { ok: true, extra: 1 });
    const http = client({ headers: { authorization: 'Bearer secret' }, query: { key: 'secret' } });
    expect(await http.get('/thing', { q: 1 }, schema)).toEqual({ ok: true });
  });

  it('retries server errors', async () => {
    reply(503);
    reply(200, { ok: true });
    expect(await client().get('/thing', { q: 1 }, schema)).toEqual({ ok: true });
  });

  it('waits out a short rate limit', async () => {
    reply(429, {}, { 'retry-after': '0.05' });
    reply(200, { ok: true });
    expect(await client().get('/thing', { q: 1 }, schema)).toEqual({ ok: true });
  });

  it('gives up on a long rate limit, and leaves the service alone until it ends', async () => {
    reply(429, {}, { 'retry-after': '3600' });
    const http = client();
    await expect(http.get('/thing', { q: 1 }, schema)).rejects.toMatchObject({ kind: 'rate-limited' });
    // Nothing is intercepted now, so a request that reached the network would be a different error.
    await expect(http.get('/thing', { q: 1 }, schema)).rejects.toMatchObject({ kind: 'rate-limited' });
  });

  it('does not retry what cannot succeed', async () => {
    reply(404);
    await expect(client().get('/thing', { q: 1 }, schema)).rejects.toMatchObject({
      kind: 'rejected',
      status: 404,
    });
    reply(200, { ok: 'yes' });
    await expect(client().get('/thing', { q: 1 }, schema)).rejects.toMatchObject({
      kind: 'invalid-response',
    });
  });

  it('reads both forms of Retry-After', () => {
    expect(retryAfterMs('2')).toBe(2_000);
    expect(retryAfterMs('Thu, 01 Jan 2026 00:00:10 GMT', Date.parse('2026-01-01T00:00:00Z'))).toBe(10_000);
  });
});

it('looks up a place once and turns a forecast into plain values', async () => {
  const stored = { findUnique: vi.fn().mockResolvedValue(null), upsert: vi.fn().mockResolvedValue({}) };
  const cache = new TtlCache({ apiCacheEntry: stored } as unknown as Database, logger);
  const weather = new WeatherClient({ logger, dispatcher: agent, baseDelayMs: 1 }, cache);
  agent
    .get('https://geocoding-api.open-meteo.com')
    .intercept({ path: '/v1/search?name=toronto&count=10' })
    .reply(200, {
      results: [{ name: 'Toronto', admin1: 'Ontario', country: 'Canada', latitude: 43.7, longitude: -79.4 }],
    });
  agent
    .get('https://api.open-meteo.com')
    .intercept({
      path: (path) => path.startsWith('/v1/forecast?') && path.includes('latitude=43.7&longitude=-79.4'),
    })
    .reply(200, {
      timezone: 'America/Toronto',
      current: {
        temperature_2m: -3.5,
        apparent_temperature: -9,
        relative_humidity_2m: 80,
        wind_speed_10m: 20,
        weather_code: 73,
      },
      daily: { temperature_2m_max: [-1], temperature_2m_min: [-8], precipitation_probability_max: [null] },
    });
  const [first] = await Promise.all([weather.findPlaces('Toronto'), weather.findPlaces(' toronto')]);
  expect(first[0]?.name).toBe('Toronto, Ontario, Canada');
  expect(stored.upsert).toHaveBeenCalledOnce();
  expect(await weather.current(first[0]!)).toMatchObject({
    description: 'Snow',
    temperature: -3.5,
    rainChance: null,
  });
});
