import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import type { Logger } from './logger.js';

const LOCK_ID = 7_293_041;

/**
 * Makes sure one bot process runs per database. Two would record every event twice.
 * Postgres releases the lock by itself when the process dies.
 */
export class InstanceLock {
  private client: pg.Client | undefined;
  private closing = false;

  constructor(
    private readonly databaseUrl: string,
    private readonly logger: Logger,
    /** Called when another process took over while the connection was down. */
    private readonly onLost: () => void,
  ) {}

  /** Waits a while for a previous process to finish shutting down. */
  async acquire(waitMs = 30_000): Promise<void> {
    const deadline = Date.now() + waitMs;
    while (!(await this.tryAcquire())) {
      if (Date.now() >= deadline) throw new Error('Another bot process is using this database');
      this.logger.info('Waiting for the previous bot process to stop');
      await sleep(2_000);
    }
  }

  async release(): Promise<void> {
    this.closing = true;
    await this.client?.end().catch(() => undefined);
  }

  private async tryAcquire(): Promise<boolean> {
    const client = new pg.Client({ connectionString: this.databaseUrl, keepAlive: true });
    client.on('error', (err) => this.logger.warn({ err }, 'The lock connection failed'));
    await client.connect();
    const { rows } = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1) AS locked', [
      LOCK_ID,
    ]);
    if (!rows[0]?.locked) {
      await client.end();
      return false;
    }
    this.client = client;
    client.once('end', () => void this.reacquire());
    return true;
  }

  private async reacquire(): Promise<void> {
    while (!this.closing) {
      await sleep(5_000);
      try {
        if (this.closing || (await this.tryAcquire())) return;
        this.onLost();
        return;
      } catch (err) {
        this.logger.warn({ err }, 'The database is still unreachable');
      }
    }
  }
}
