import { pino, type Logger } from 'pino';
import type { Env } from '../config/env.js';

export type { Logger };

export function createLogger(env: Pick<Env, 'nodeEnv' | 'logLevel'>): Logger {
  return pino({
    level: env.logLevel,
    redact: ['token', '*.token', 'authorization', '*.authorization', 'databaseUrl', '*.databaseUrl'],
    ...(env.nodeEnv === 'development' && { transport: { target: 'pino-pretty' } }),
  });
}
