import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env.js';
import { defaultSettings, guildSettings, LOG_CATEGORIES } from '../../src/config/settings.js';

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
    expect(load).toThrow(/OWNER_IDS[\s\S]*|DATABASE_URL/);
    expect(load).toThrow(/DISCORD_TOKEN/);
    expect(load).not.toThrow(/hunter2/);
  });

  it('treats an empty optional key as missing', () => {
    expect(loadEnv({ ...valid, OPEN_METEO_API_KEY: ' ' }).apiKeys.openMeteo).toBeUndefined();
  });
});

describe('server settings', () => {
  it('records everything by default', () => {
    const { logging } = defaultSettings();
    expect(logging.disabledCategories).toEqual([]);
    expect(logging.storeContent).toBe(true);
    expect(LOG_CATEGORIES.length).toBe(10);
  });

  it('fills in settings that were added after a server was stored', () => {
    expect(guildSettings.parse({ timezone: 'Europe/Paris' }).moderation.antiSpam.maxMessages).toBe(7);
  });

  it('rejects an unknown time zone', () => {
    expect(guildSettings.safeParse({ timezone: 'Mars/Olympus' }).success).toBe(false);
  });
});
