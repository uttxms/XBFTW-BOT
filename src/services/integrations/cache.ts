import type { Database, Prisma } from '../../core/database.js';
import type { Logger } from '../../core/logger.js';

const MAX_ENTRIES = 1_000;

/**
 * Remembers API responses for a while. Persisted entries survive restarts, for data that rarely changes
 * or is expensive to fetch again.
 */
export class TtlCache {
  private readonly memory = new Map<string, { value: unknown; expiresAt: number }>();
  private readonly loading = new Map<string, Promise<unknown>>();

  constructor(
    private readonly db: Database,
    private readonly logger: Logger,
  ) {}

  /** Returns the cached value or loads it. Simultaneous requests for the same key share one load. */
  async remember<T extends Prisma.InputJsonValue>(
    key: string,
    options: { ttlMs: number; persist?: boolean },
    load: () => Promise<T>,
  ): Promise<T> {
    const hit = this.memory.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.value as T;
    const running = this.loading.get(key);
    if (running) return running as Promise<T>;

    const work = this.fill(key, options, load).finally(() => this.loading.delete(key));
    this.loading.set(key, work);
    return work;
  }

  private async fill<T extends Prisma.InputJsonValue>(
    key: string,
    { ttlMs, persist }: { ttlMs: number; persist?: boolean },
    load: () => Promise<T>,
  ): Promise<T> {
    if (persist) {
      const stored = await this.quietly(() => this.db.apiCacheEntry.findUnique({ where: { key } }));
      if (stored && stored.expiresAt.getTime() > Date.now()) {
        this.keep(key, stored.value, stored.expiresAt.getTime());
        return stored.value as T;
      }
    }
    const value = await load();
    const expiresAt = Date.now() + ttlMs;
    this.keep(key, value, expiresAt);
    if (persist) {
      const row = { value, expiresAt: new Date(expiresAt) };
      await this.quietly(() =>
        this.db.apiCacheEntry.upsert({ where: { key }, create: { key, ...row }, update: row }),
      );
    }
    return value;
  }

  private keep(key: string, value: unknown, expiresAt: number): void {
    this.memory.delete(key);
    this.memory.set(key, { value, expiresAt });
    if (this.memory.size > MAX_ENTRIES) {
      for (const oldest of this.memory.keys()) {
        this.memory.delete(oldest);
        break;
      }
    }
  }

  /** A cache that is down only makes things slower. */
  private async quietly<T>(operation: () => Promise<T>): Promise<T | null> {
    try {
      return await operation();
    } catch (err) {
      this.logger.warn({ err }, 'The API cache table is not available');
      return null;
    }
  }
}
