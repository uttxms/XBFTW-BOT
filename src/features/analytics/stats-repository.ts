import type { Transaction } from '../../core/database.js';

/** Counter columns of daily_user_stats, by property name. */
export const USER_COUNTERS = {
  messages: 'messages',
  replies: 'replies',
  attachments: 'attachments',
  edits: 'edits',
  deletions: 'deletions',
  reactionsGiven: 'reactions_given',
  reactionsReceived: 'reactions_received',
  commands: 'commands',
  voiceSeconds: 'voice_seconds',
  streamSeconds: 'stream_seconds',
  cameraSeconds: 'camera_seconds',
  onlineSeconds: 'online_seconds',
} as const;
export type UserCounter = keyof typeof USER_COUNTERS;

interface DayRow {
  guildId: string;
  /** `YYYY-MM-DD` in the server's time zone. */
  day: string;
}
export type UserDelta = DayRow & { kind: 'user'; userId: string } & Partial<Record<UserCounter, number>>;
export type GameDelta = DayRow & { kind: 'game'; userId: string; game: string; seconds: number };
export type ChannelDelta = DayRow & {
  kind: 'channel';
  channelId: string;
  messages?: number;
  voiceSeconds?: number;
};
export type StatDelta = UserDelta | GameDelta | ChannelDelta;

/** Column names are constants from this file. Values only ever travel as one JSON parameter. */
function incrementSql(table: string, keys: string[], counters: string[]): string {
  const columns = [...keys, ...counters];
  const typeOf = (column: string) =>
    counters.includes(column) ? 'integer' : column === 'day' ? 'date' : 'text';
  return `
    INSERT INTO ${table} (${columns.join(', ')})
    SELECT ${[...keys, ...counters.map((c) => `SUM(COALESCE(${c}, 0))::integer`)].join(', ')}
    FROM jsonb_to_recordset($1::jsonb) AS t(${columns.map((c) => `${c} ${typeOf(c)}`).join(', ')})
    GROUP BY ${keys.join(', ')}
    ORDER BY ${keys.join(', ')}
    ON CONFLICT (${keys.join(', ')}) DO UPDATE SET
    ${counters.map((c) => `${c} = ${table}.${c} + EXCLUDED.${c}`).join(', ')}`;
}

const USER_SQL = incrementSql(
  'daily_user_stats',
  ['guild_id', 'user_id', 'day'],
  Object.values(USER_COUNTERS),
);
const GAME_SQL = incrementSql('daily_game_stats', ['guild_id', 'user_id', 'game', 'day'], ['seconds']);
const CHANNEL_SQL = incrementSql(
  'daily_channel_stats',
  ['guild_id', 'channel_id', 'day'],
  ['messages', 'voice_seconds'],
);

const COLUMN_NAMES: Record<string, string> = {
  ...USER_COUNTERS,
  guildId: 'guild_id',
  userId: 'user_id',
  channelId: 'channel_id',
  day: 'day',
  game: 'game',
  seconds: 'seconds',
};

function toRows(deltas: StatDelta[]): string {
  return JSON.stringify(
    deltas.map((delta) =>
      // `kind` has no column and is left out.
      Object.fromEntries(
        Object.entries(delta).flatMap(([name, value]) => {
          const column = COLUMN_NAMES[name];
          return column ? [[column, value]] : [];
        }),
      ),
    ),
  );
}

/**
 * Adds counter increments. Rows are written in key order, so concurrent batches cannot deadlock.
 * Not idempotent on its own: callers make sure one increment is applied once.
 */
export async function incrementStats(tx: Transaction, deltas: StatDelta[]): Promise<void> {
  for (const [kind, sql] of [
    ['user', USER_SQL],
    ['game', GAME_SQL],
    ['channel', CHANNEL_SQL],
  ] as const) {
    const rows = deltas.filter((delta) => delta.kind === kind);
    if (rows.length > 0) await tx.$executeRawUnsafe(sql, toRows(rows));
  }
}
