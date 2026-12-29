import type { Env } from '../../config/env.js';
import type { Database } from '../../core/database.js';
import type { Logger } from '../../core/logger.js';
import { TtlCache } from './cache.js';
import { WeatherClient } from './weather.js';

/** Every external API the bot uses. This is the only place that hands out API keys. */
export function createIntegrations(env: Pick<Env, 'apiKeys'>, db: Database, logger: Logger) {
  const cache = new TtlCache(db, logger);
  return {
    weather: new WeatherClient({ logger }, cache, env.apiKeys.openMeteo),
  };
}

export type Integrations = ReturnType<typeof createIntegrations>;
