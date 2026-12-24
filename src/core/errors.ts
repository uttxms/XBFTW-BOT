import type { Database } from './database.js';
import type { Logger } from './logger.js';

/** A problem the person can understand and fix. Its message is shown to them as is. */
export class UserError extends Error {}

/** Logs unexpected errors and keeps them for the owner's error summary. */
export class ErrorReporter {
  constructor(
    private readonly db: Database,
    private readonly logger: Logger,
  ) {}

  report(source: string, error: unknown, guildId?: string): void {
    const err = error instanceof Error ? error : new Error(String(error));
    this.logger.error({ err, source, guildId }, err.message);
    this.db.errorRecord
      .create({
        data: {
          source,
          message: err.message.slice(0, 1000),
          stack: err.stack?.slice(0, 4000) ?? null,
          guildId: guildId ?? null,
        },
      })
      .catch((failure: unknown) => this.logger.warn({ err: failure }, 'Could not store an error record'));
  }
}
