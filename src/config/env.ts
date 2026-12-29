import { z } from 'zod';

const snowflake = z.string().regex(/^\d{17,20}$/, 'must be a Discord id (17 to 20 digits)');

const snowflakeList = z
  .string()
  .transform((value) =>
    value
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean),
  )
  .pipe(z.array(snowflake).min(1, 'needs at least one id'));

const optionalSecret = z
  .string()
  .optional()
  .transform((value) => value?.trim() || undefined);

const optionalUrl = optionalSecret.pipe(
  z.url({ protocol: /^https?$/, error: 'must be an http:// or https:// URL' }).optional(),
);

/** Settings that only work together. */
const PAIRS = [
  ['GATUS_URL', 'GATUS_TOKEN'],
  ['JELLYFIN_URL', 'JELLYFIN_API_KEY'],
  ['JELLYSTAT_URL', 'JELLYSTAT_API_KEY'],
] as const;

const variables = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  DISCORD_TOKEN: z.string().min(20, 'is missing or too short'),
  DISCORD_CLIENT_ID: snowflake,
  /** Servers the bot may serve. Everything from any other server is ignored. */
  AUTHORIZED_GUILD_IDS: snowflakeList,
  OWNER_IDS: snowflakeList,
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/, error: 'must be a postgresql:// URL' }),
  HEALTH_FILE: z.string().default('/tmp/xbftw-healthy'),
  OPEN_METEO_API_KEY: optionalSecret,
  GATUS_URL: optionalUrl,
  /** Only for check-ins. Reading the status needs none. */
  GATUS_TOKEN: optionalSecret,
  GATUS_GROUPS: z
    .string()
    .default('')
    .transform((value) =>
      value
        .split(',')
        .map((name) => name.trim())
        .filter(Boolean),
    ),
  JELLYFIN_URL: optionalUrl,
  JELLYFIN_API_KEY: optionalSecret,
  JELLYSTAT_URL: optionalUrl,
  JELLYSTAT_API_KEY: optionalSecret,
});

const schema = variables.superRefine((env, issues) => {
  for (const [url, key] of PAIRS) {
    if (env[key] && !env[url]) issues.addIssue({ code: 'custom', path: [url], message: 'is missing' });
    if (env[url] && !env[key] && url !== 'GATUS_URL') {
      issues.addIssue({ code: 'custom', path: [key], message: 'is missing' });
    }
  }
});

/** A self-hosted service and the key for it. */
export interface ServiceAccess {
  url: string;
  key: string;
}

const access = (url: string | undefined, key: string | undefined): ServiceAccess | undefined =>
  url && key ? { url, key } : undefined;

export interface Env {
  nodeEnv: 'development' | 'test' | 'production';
  logLevel: string;
  token: string;
  clientId: string;
  authorizedGuildIds: ReadonlySet<string>;
  ownerIds: ReadonlySet<string>;
  databaseUrl: string;
  healthFile: string;
  apiKeys: { openMeteo: string | undefined };
  /** Without a token the bot shows the status, but does not check in. No groups means all of them. */
  gatus: { url: string; token: string | undefined; groups: string[] } | undefined;
  jellyfin: ServiceAccess | undefined;
  jellystat: ServiceAccess | undefined;
}

export class EnvError extends Error {}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    // Names and reasons only. Values can be secrets.
    const problems = parsed.error.issues.map(({ path, message }) => {
      const name = path.join('.');
      return `  ${name}: ${source[name] ? message : 'is missing'}`;
    });
    throw new EnvError(`Invalid environment:\n${problems.join('\n')}`);
  }
  const env = parsed.data;
  return {
    nodeEnv: env.NODE_ENV,
    logLevel: env.LOG_LEVEL,
    token: env.DISCORD_TOKEN,
    clientId: env.DISCORD_CLIENT_ID,
    authorizedGuildIds: new Set(env.AUTHORIZED_GUILD_IDS),
    ownerIds: new Set(env.OWNER_IDS),
    databaseUrl: env.DATABASE_URL,
    healthFile: env.HEALTH_FILE,
    apiKeys: { openMeteo: env.OPEN_METEO_API_KEY },
    gatus: env.GATUS_URL
      ? { url: env.GATUS_URL, token: env.GATUS_TOKEN, groups: env.GATUS_GROUPS }
      : undefined,
    jellyfin: access(env.JELLYFIN_URL, env.JELLYFIN_API_KEY),
    jellystat: access(env.JELLYSTAT_URL, env.JELLYSTAT_API_KEY),
  };
}
