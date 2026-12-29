/** Remembers when each member may use each command again. */
export class Cooldowns {
  private readonly readyAt = new Map<string, number>();

  /** Starts a cooldown, or returns how many seconds are left of the current one. */
  take(key: string, seconds: number, now = Date.now()): number {
    const ready = this.readyAt.get(key) ?? 0;
    if (ready > now) return Math.ceil((ready - now) / 1000);
    this.readyAt.set(key, now + seconds * 1000);
    if (this.readyAt.size > 1000) this.sweep(now);
    return 0;
  }

  private sweep(now: number): void {
    for (const [key, ready] of this.readyAt) if (ready <= now) this.readyAt.delete(key);
  }
}
