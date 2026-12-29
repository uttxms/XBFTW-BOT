import type { Env } from '../../config/env.js';
import type { Database } from '../../core/database.js';
import type { Logger } from '../../core/logger.js';
import { TtlCache } from './cache.js';
import { GatusClient } from './gatus.js';
import { JellyfinClient } from './jellyfin.js';
import { JellystatClient } from './jellystat.js';
import { WeatherClient } from './weather.js';

/**
 * Every external API the bot uses. This is the only place that hands out API keys. Services that are not
 * configured are null.
 */
export function createIntegrations(
  env: Pick<Env, 'apiKeys' | 'gatus' | 'jellyfin' | 'jellystat'>,
  db: Database,
  logger: Logger,
) {
  const cache = new TtlCache(db, logger);
  return {
    weather: new WeatherClient({ logger }, cache, env.apiKeys.openMeteo),
    gatus: env.gatus ? new GatusClient({ logger }, cache, env.gatus) : null,
    jellyfin: env.jellyfin ? new JellyfinClient({ logger }, env.jellyfin) : null,
    jellystat: env.jellystat ? new JellystatClient({ logger }, env.jellystat) : null,
  };
}

export type Integrations = ReturnType<typeof createIntegrations>;
