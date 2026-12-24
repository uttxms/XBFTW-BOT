import { randomUUID } from 'node:crypto';
import { isTransient } from './database.js';

export interface WriteBufferOptions<T> {
  name: string;
  /**
   * Writes one batch in a single transaction. The same id is passed again when a batch is retried,
   * so a writer that is not naturally idempotent can record it and skip a batch that did commit.
   */
  write(items: T[], batchId: string): Promise<void>;
  /** Called when items are lost for good. */
  onDrop(count: number, error: unknown): void;
  flushMs?: number;
  batchSize?: number;
  /** Oldest items are dropped above this, so a long database outage cannot exhaust memory. */
  maxQueued?: number;
}

interface Batch<T> {
  id: string;
  items: T[];
}

/** Collects writes and sends them in batches, in order, one batch at a time. */
export class WriteBuffer<T> {
  readonly name: string;
  dropped = 0;
  private queue: T[] = [];
  /** Batches that were attempted. Their contents never change, because they may have committed. */
  private pending: Batch<T>[] = [];
  private timer: NodeJS.Timeout | undefined;
  private draining: Promise<void> | undefined;
  private failures = 0;

  constructor(private readonly options: WriteBufferOptions<T>) {
    this.name = options.name;
  }

  get size(): number {
    return this.queue.length + this.pending.reduce((sum, batch) => sum + batch.items.length, 0);
  }

  add(...items: T[]): void {
    this.queue.push(...items);
    const excess = this.queue.length - (this.options.maxQueued ?? 50_000);
    if (excess > 0) {
      this.queue.splice(0, excess);
      this.drop(excess, new Error('The write queue is full'));
    }
    if (this.queue.length >= this.batchSize && this.failures === 0) void this.drain();
    else this.schedule();
  }

  /** Resolves true when everything queued so far is in the database. */
  async flush(): Promise<boolean> {
    // A drain that is already running may have started before the latest items were added.
    await this.draining;
    await this.drain();
    return this.size === 0;
  }

  /** Tries for a limited time to write what is left. */
  async close(timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!(await this.flush()) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    clearTimeout(this.timer);
    if (this.size > 0) this.drop(this.size, new Error('Shut down before the queue was written'));
  }

  private get batchSize(): number {
    return this.options.batchSize ?? 500;
  }

  private schedule(): void {
    if (this.timer) return;
    const base = this.options.flushMs ?? 2_000;
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        void this.drain();
      },
      Math.min(base * 2 ** this.failures, 60_000),
    );
  }

  private drain(): Promise<void> {
    this.draining ??= this.writeAll().finally(() => {
      this.draining = undefined;
      if (this.size > 0) this.schedule();
    });
    return this.draining;
  }

  private async writeAll(): Promise<void> {
    while (this.size > 0) {
      const batch = this.pending[0] ?? { id: randomUUID(), items: this.queue.splice(0, this.batchSize) };
      if (this.pending.length === 0) this.pending.push(batch);
      try {
        await this.options.write(batch.items, batch.id);
        this.pending.shift();
        this.failures = 0;
      } catch (error) {
        if (isTransient(error)) {
          this.failures = Math.min(this.failures + 1, 6);
          return;
        }
        // The data itself was refused. Halve the batch until the bad item is alone, and drop only that.
        this.pending.shift();
        if (batch.items.length === 1) {
          this.drop(1, error);
        } else {
          const middle = Math.ceil(batch.items.length / 2);
          this.pending.unshift(
            { id: randomUUID(), items: batch.items.slice(0, middle) },
            { id: randomUUID(), items: batch.items.slice(middle) },
          );
        }
      }
    }
  }

  private drop(count: number, error: unknown): void {
    this.dropped += count;
    this.options.onDrop(count, error);
  }
}
