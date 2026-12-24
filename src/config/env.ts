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

const schema = z.object({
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
});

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
  };
}
