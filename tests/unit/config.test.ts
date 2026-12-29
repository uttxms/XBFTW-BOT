import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env.js';
import { guildSettings } from '../../src/config/settings.js';

const valid = {
  DISCORD_TOKEN: 'x'.repeat(60),
  DISCORD_CLIENT_ID: '100000000000000001',
  AUTHORIZED_GUILD_IDS: '100000000000000002, 100000000000000003',
  OWNER_IDS: '100000000000000004',
  DATABASE_URL: 'postgresql://bot:secret@localhost:5432/bot',
};

describe('environment', () => {
  it('reads lists of ids', () => {
    expect([...loadEnv(valid).authorizedGuildIds]).toEqual(['100000000000000002', '100000000000000003']);
  });

  it('names every problem without showing values', () => {
    const load = () =>
      loadEnv({ ...valid, OWNER_IDS: 'hunter2', DATABASE_URL: 'mysql://root:hunter2@db', DISCORD_TOKEN: '' });
    for (const name of ['OWNER_IDS', 'DATABASE_URL', 'DISCORD_TOKEN']) expect(load).toThrow(name);
    expect(load).not.toThrow(/hunter2/);
  });

  it('treats an empty optional key as missing', () => {
    expect(loadEnv({ ...valid, OPEN_METEO_API_KEY: ' ' }).apiKeys.openMeteo).toBeUndefined();
  });
});

describe('connected services', () => {
  it('are off when their variables are empty', () => {
    const env = loadEnv({ ...valid, GATUS_URL: '', JELLYFIN_URL: '', JELLYFIN_API_KEY: ' ' });
    expect([env.gatus, env.jellyfin, env.jellystat]).toEqual([undefined, undefined, undefined]);
  });

  it('need an address and a key, except that Gatus can be read without one', () => {
    expect(loadEnv({ ...valid, GATUS_URL: 'https://status.test' }).gatus).toMatchObject({ groups: [] });
    expect(() => loadEnv({ ...valid, JELLYFIN_URL: 'http://jellyfin:8096' })).toThrow(
      'JELLYFIN_API_KEY: is missing',
    );
    expect(() => loadEnv({ ...valid, GATUS_TOKEN: 'x' })).toThrow('GATUS_URL: is missing');
    expect(() => loadEnv({ ...valid, GATUS_URL: 'status.test' })).toThrow('GATUS_URL: must be');
  });
});

describe('server settings', () => {
  it('fills in settings that were added after a server was stored', () => {
    expect(guildSettings.parse({ timezone: 'Europe/Paris' }).moderation.antiSpam.maxMessages).toBe(7);
  });

  it('rejects an unknown time zone', () => {
    expect(guildSettings.safeParse({ timezone: 'Mars/Olympus' }).success).toBe(false);
  });
});
