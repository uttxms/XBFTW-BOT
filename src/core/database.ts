import { PrismaPg } from '@prisma/adapter-pg';
import { setTimeout as sleep } from 'node:timers/promises';
import { Prisma, PrismaClient } from '../generated/prisma/client.js';

export type Database = PrismaClient;
export type Transaction = Prisma.TransactionClient;
export { Prisma };

export function createDatabase(url: string): Database {
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString: url, max: 10, connectionTimeoutMillis: 10_000 }),
  });
}

// Prisma: unreachable, timed out, closed, pool exhausted, write conflict.
const TRANSIENT_PRISMA = new Set(['P1001', 'P1002', 'P1008', 'P1017', 'P2024', 'P2028', 'P2034']);
// Postgres: connection loss (08), too many connections (53), shutdown (57P), serialization and deadlock.
const TRANSIENT_POSTGRES = /^(08|53|57P)|^(40001|40P01)$/;
const TRANSIENT_SOCKET = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'ENOTFOUND',
  'EAI_AGAIN',
]);

/** True when the same query may succeed later, because the fault is the connection and not the data. */
export function isTransient(error: unknown): boolean {
  for (let current = error, depth = 0; current instanceof Object && depth < 6; depth++) {
    const { code, originalCode, cause, meta, message } = current as Record<string, unknown>;
    for (const value of [code, originalCode]) {
      if (typeof value !== 'string') continue;
      if (TRANSIENT_PRISMA.has(value) || TRANSIENT_SOCKET.has(value) || TRANSIENT_POSTGRES.test(value)) {
        return true;
      }
    }
    if (
      typeof message === 'string' &&
      /connection terminated|timeout exceeded when trying to connect/i.test(message)
    ) {
      return true;
    }
    current = cause ?? (meta as { driverAdapterError?: unknown } | undefined)?.driverAdapterError;
  }
  return false;
}

/** Runs an idempotent operation again after a transient database error. */
export async function withRetry<T>(operation: () => Promise<T>, attempts = 4): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= attempts || !isTransient(error)) throw error;
      await sleep(200 * 2 ** attempt);
    }
  }
}

/** Postgres text cannot hold NUL, and JSON cannot hold half of a surrogate pair. */
export function cleanText(text: string): string {
  return text.replaceAll('\u0000', '').toWellFormed();
}
