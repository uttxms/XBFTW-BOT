import { App } from './app.js';
import { EnvError, loadEnv, type Env } from './config/env.js';
import { createClient } from './core/client.js';
import { createDatabase } from './core/database.js';
import { InstanceLock } from './core/instance-lock.js';
import { createLogger } from './core/logger.js';

function readEnv(): Env {
  try {
    return loadEnv();
  } catch (error) {
    if (!(error instanceof EnvError)) throw error;
    console.error(error.message);
    process.exit(1);
  }
}

const env = readEnv();
const logger = createLogger(env);
const db = createDatabase(env.databaseUrl);
const client = createClient();
const lock = new InstanceLock(env.databaseUrl, logger, () => void shutdown('another process took over', 1));

let app: App | undefined;
let stopping = false;

async function shutdown(reason: string, exitCode = 0): Promise<void> {
  if (stopping) return;
  stopping = true;
  logger.info({ reason }, 'Shutting down');
  // Docker kills the process after its grace period, so give up shortly before that.
  setTimeout(() => {
    logger.error('Shutdown took too long');
    process.exit(1);
  }, 25_000).unref();
  try {
    await app?.stop();
    await lock.release();
    await db.$disconnect();
  } catch (err) {
    logger.error({ err }, 'Shutdown was not clean');
    exitCode = 1;
  }
  process.exit(exitCode);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (err) => logger.error({ err }, 'Unhandled rejection'));
process.on('uncaughtException', (err) => {
  // The state of the process is unknown now. Save what is in memory and let Docker start a fresh one.
  logger.fatal({ err }, 'Uncaught exception');
  void shutdown('uncaught exception', 1);
});

try {
  await lock.acquire();
  app = await App.create({
    env,
    logger,
    db,
    client,
    requestShutdown: (reason) => void shutdown(reason, 1),
  });
  await app.prepare();
  await client.login(env.token);
  app.startJobs();
} catch (err) {
  logger.fatal({ err }, 'Could not start');
  await shutdown('startup failed', 1);
}
