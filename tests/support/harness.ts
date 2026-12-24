import { App } from '../../src/app.js';
import { loadEnv } from '../../src/config/env.js';
import { createClient } from '../../src/core/client.js';
import type { Database } from '../../src/core/database.js';
import { createLogger } from '../../src/core/logger.js';
import { TEST_DATABASE_URL } from './database.js';
import { BOT_ID, GUILD_ID, OWNER_ID, type FakeDiscord } from './fake-discord.js';

const env = loadEnv({
  NODE_ENV: 'test',
  LOG_LEVEL: process.env.TEST_LOG_LEVEL ?? 'fatal',
  DISCORD_TOKEN: `${Buffer.from(BOT_ID).toString('base64')}.fake.token`,
  DISCORD_CLIENT_ID: BOT_ID,
  AUTHORIZED_GUILD_IDS: GUILD_ID,
  OWNER_IDS: OWNER_ID,
  DATABASE_URL: TEST_DATABASE_URL,
});

/** Starts the real application against the fake Discord. */
export async function startApp(db: Database, discord: FakeDiscord): Promise<App> {
  const client = createClient(discord.clientOptions);
  const app = await App.create({
    env,
    logger: createLogger(env),
    db,
    client,
    requestShutdown: () => undefined,
  });
  await app.prepare();
  await client.login(env.token);
  await until(async () => (await db.member.count({ where: { guildId: GUILD_ID, leftAt: null } })) >= 4);
  return app;
}

/** Waits until everything that happened so far is in the database. */
export async function settle(app: App): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 60));
  await app.ctx.pipeline.settle();
  for (const buffer of app.ctx.buffers) await buffer.flush();
}

export async function until<T>(check: () => Promise<T> | T, timeoutMs = 8_000): Promise<T & {}> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${check.toString()}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
