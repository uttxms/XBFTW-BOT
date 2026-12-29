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

  /** Stops new runs and waits for the current ones. */
  async stop(): Promise<void> {
    this.timers.forEach(clearInterval);
    await Promise.all(this.running.values());
  }
}
