import type { Prisma } from '../../core/database.js';
import { type Database } from '../../core/database.js';
import type { ErrorReporter } from '../../core/errors.js';
import { WriteBuffer } from '../../core/write-buffer.js';
import type { SessionEnd, SessionKind } from '../../generated/prisma/enums.js';
import { incrementStats, type StatDelta } from './stats-repository.js';

export interface SessionRow {
  kind: 'session';
  id: string;
  guildId: string;
  userId: string;
  sessionKind: SessionKind;
  subject: string;
  startedAt: string;
  startObserved: boolean;
  observedUntil: string;
  endedAt: string | null;
  endReason: SessionEnd | null;
  streamSeconds: number;
  cameraSeconds: number;
  mutedSeconds: number;
  deafenedSeconds: number;
}

export type ActivityWrite = StatDelta | SessionRow;

/**
 * Buffers session checkpoints together with the time they credit. Both commit in one transaction with a
 * receipt, so totals always match sessions and a retried batch is never counted twice.
 */
export function createActivityBuffer(db: Database, errors: ErrorReporter): WriteBuffer<ActivityWrite> {
  return new WriteBuffer<ActivityWrite>({
    name: 'activity',
    onDrop: (count, error) =>
      errors.report('buffer:activity', new Error(`${count} activity writes lost`, { cause: error })),
    write: (items, batchId) =>
      db.$transaction(async (tx) => {
        const receipt = await tx.flushReceipt.createMany({ data: [{ id: batchId }], skipDuplicates: true });
        if (receipt.count === 0) return;

        // Only the latest state of a session matters.
        const sessions = new Map<string, SessionRow>();
        const deltas: StatDelta[] = [];
        for (const item of items) {
          if (item.kind === 'session') sessions.set(item.id, item);
          else deltas.push(item);
        }
        if (sessions.size > 0) await upsertSessions(tx, [...sessions.values()]);
        await incrementStats(tx, deltas);
      }),
  });
}

async function upsertSessions(tx: Prisma.TransactionClient, rows: SessionRow[]): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO activity_sessions (
      id, guild_id, user_id, kind, subject, started_at, start_observed, observed_until, ended_at, end_reason,
      stream_seconds, camera_seconds, muted_seconds, deafened_seconds
    )
    SELECT "id", "guildId", "userId", "sessionKind"::session_kind, "subject", "startedAt", "startObserved",
           "observedUntil", "endedAt", "endReason"::session_end,
           "streamSeconds", "cameraSeconds", "mutedSeconds", "deafenedSeconds"
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS t(
      "id" uuid, "guildId" text, "userId" text, "sessionKind" text, "subject" text, "startedAt" timestamptz,
      "startObserved" boolean, "observedUntil" timestamptz, "endedAt" timestamptz, "endReason" text,
      "streamSeconds" integer, "cameraSeconds" integer, "mutedSeconds" integer, "deafenedSeconds" integer
    )
    ORDER BY "id"
    ON CONFLICT (id) DO UPDATE SET
      observed_until = EXCLUDED.observed_until,
      ended_at = EXCLUDED.ended_at,
      end_reason = EXCLUDED.end_reason,
      stream_seconds = EXCLUDED.stream_seconds,
      camera_seconds = EXCLUDED.camera_seconds,
      muted_seconds = EXCLUDED.muted_seconds,
      deafened_seconds = EXCLUDED.deafened_seconds`;
}
