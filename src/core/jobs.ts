import type { ErrorReporter } from './errors.js';

/** Runs background work on fixed intervals. A job never overlaps itself. */
export class JobRunner {
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly running = new Map<string, Promise<void>>();

  constructor(private readonly errors: ErrorReporter) {}

  every(name: string, intervalMs: number, job: () => Promise<void> | void): void {
    this.timers.push(
      setInterval(() => {
        if (this.running.has(name)) return;
        const run = (async () => job())()
          .catch((error: unknown) => this.errors.report(`job:${name}`, error))
          .finally(() => this.running.delete(name));
        this.running.set(name, run);
      }, intervalMs),
    );
  }

  /**
   * Stops new runs and waits a limited time for the current ones. A job that waits for a slow service must
   * not use up the time that is left to save what is in memory.
   */
  async stop(timeoutMs = 5_000): Promise<void> {
    this.timers.forEach(clearInterval);
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.all(this.running.values()),
      new Promise((resolve) => (timer = setTimeout(resolve, timeoutMs))),
    ]);
    clearTimeout(timer);
  }
}
