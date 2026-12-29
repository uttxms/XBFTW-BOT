import { writeFile } from 'node:fs/promises';
import { GatewayDispatchEvents, RESTEvents, type Client } from 'discord.js';
import type { Env } from './config/env.js';
import { AccessControl } from './core/access.js';
import type { Database } from './core/database.js';
import { Dispatcher } from './core/dispatcher.js';
import { ErrorReporter } from './core/errors.js';
import { isGatewayEvent } from './core/event.js';
import { JobRunner } from './core/jobs.js';
import { loadDefinitions } from './core/loader.js';
import type { Logger } from './core/logger.js';
import { CommandRegistry } from './core/registry.js';
import { createActivityBuffer } from './features/analytics/activity-buffer.js';
import { ActivityRecorder } from './features/analytics/activity-recorder.js';
import { ExportService } from './features/analytics/export-service.js';
import { MemberDirectory } from './features/analytics/member-directory.js';
import { ObservationService } from './features/analytics/observation.js';
import { SessionTracker } from './features/analytics/session-tracker.js';
import { StatsService } from './features/analytics/stats-service.js';
import { BirthdayService } from './features/birthdays/birthday-service.js';
import { JellyfinService } from './features/jellyfin/jellyfin-service.js';
import { EventLog } from './features/logging/event-log.js';
import { LogPublisher } from './features/logging/log-publisher.js';
import { MessageArchive } from './features/logging/message-archive.js';
import { CaseRepository } from './features/moderation/case-repository.js';
import { Guardian } from './features/moderation/guardian.js';
import { ModerationService } from './features/moderation/moderation-service.js';
import { OnboardingService } from './features/onboarding/onboarding-service.js';
import { RoleMenuService } from './features/onboarding/role-menus.js';
import { PresenceService } from './features/owner/presence-service.js';
import { DataService } from './features/privacy/data-service.js';
import { LockService } from './features/protection/lock-service.js';
import { RecoveryService } from './features/protection/recovery-service.js';
import { SnapshotService } from './features/protection/snapshots.js';
import { EventPipeline } from './pipeline/pipeline.js';
import { IntegrationError } from './services/integrations/http-client.js';
import { createIntegrations } from './services/integrations/index.js';
import { PrivacyPolicy } from './services/privacy-policy.js';
import { SettingsService } from './services/settings.js';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

export type AppContext = Awaited<ReturnType<typeof createContext>>;

interface Dependencies {
  env: Env;
  logger: Logger;
  db: Database;
  client: Client;
  /** Ends the process in an orderly way. */
  requestShutdown: (reason: string) => void;
}

/** Builds every service once and hands them to commands and events as one typed object. */
async function createContext({ env, logger, db, client, requestShutdown }: Dependencies) {
  const errors = new ErrorReporter(db, logger);
  const settings = new SettingsService(db, logger);
  const policy = new PrivacyPolicy(env.authorizedGuildIds, settings);
  const pipeline = new EventPipeline(policy, errors);

  const activityBuffer = createActivityBuffer(db, errors);
  const sessions = new SessionTracker(
    activityBuffer,
    (guildId) => settings.get(guildId).timezone,
    (guildId, kind) => policy.mayRecordCategory(guildId, kind === 'VOICE' ? 'voice' : 'presence'),
  );
  const recorder = new ActivityRecorder(activityBuffer, sessions, settings, policy);
  const members = new MemberDirectory(db);
  const archive = new MessageArchive(db, settings, policy, errors);
  const eventLog = new EventLog(db, errors);
  const publisher = new LogPublisher(client, settings, policy, logger);

  const cases = new CaseRepository(db);
  const moderation = new ModerationService(client as Client<true>, cases, settings, pipeline, errors);
  const snapshots = new SnapshotService(db);
  const locks = new LockService(db, moderation, snapshots, logger);
  const recovery = new RecoveryService(db, snapshots, locks, moderation, settings, logger);
  const onboarding = new OnboardingService(client, db, settings, pipeline, errors);
  const stats = new StatsService(db, settings);
  const integrations = createIntegrations(env, db, logger);
  const buffers = [archive.buffer, eventLog.buffer, activityBuffer];

  // Recorders come first. They only queue, so what happened is noted before anything acts on it.
  pipeline.register(
    archive,
    eventLog,
    recorder,
    members,
    publisher,
    new Guardian(client, db, settings, moderation, pipeline, logger),
    onboarding,
  );
  settings.onChange((guildId, actorId, summary) =>
    pipeline.publish({ type: 'config.update', guildId, actorId, data: { change: summary } }),
  );

  return {
    env,
    logger,
    db,
    client,
    requestShutdown,
    errors,
    settings,
    policy,
    pipeline,
    buffers,
    sessions,
    publisher,
    birthdays: new BirthdayService(client, db, settings, policy, logger),
    cases,
    moderation,
    snapshots,
    locks,
    recovery,
    onboarding,
    roleMenus: new RoleMenuService(db, onboarding),
    stats,
    exports: new ExportService(db, stats),
    data: new DataService(db, settings, pipeline, sessions, buffers, logger),
    observation: new ObservationService(
      client,
      db,
      pipeline,
      settings,
      policy,
      sessions,
      recorder,
      members,
      errors,
      logger,
    ),
    access: new AccessControl(env.ownerIds),
    presence: new PresenceService(client, db),
    registry: await CommandRegistry.load(),
    integrations,
    jellyfin: new JellyfinService(client, db, integrations, settings, policy, logger),
  };
}

export class App {
  private constructor(
    readonly ctx: AppContext,
    private readonly jobs: JobRunner,
    private readonly dispatcher: Dispatcher,
  ) {}

  static async create(dependencies: Dependencies): Promise<App> {
    const ctx = await createContext(dependencies);
    const app = new App(ctx, new JobRunner(ctx.errors), new Dispatcher(ctx));
    await app.listen();
    return app;
  }

  /** Restores state from the database. Runs before connecting, so no event finds the bot unprepared. */
  async prepare(): Promise<void> {
    await this.ctx.settings.loadKnown();
    await this.ctx.presence.load();
    await this.ctx.observation.recoverFromLastRun();
  }

  startJobs(): void {
    const {
      observation,
      moderation,
      birthdays,
      data,
      snapshots,
      client,
      policy,
      env,
      db,
      jellyfin,
      integrations,
    } = this.ctx;
    this.jobs.every('session checkpoint', MINUTE, () => observation.checkpoint());
    this.jobs.every('heartbeat', 30 * SECOND, async () => {
      await observation.beat();
      // Docker looks at the age of this file.
      if (client.isReady()) {
        await db.$queryRaw`SELECT 1`;
        await writeFile(env.healthFile, new Date().toISOString());
      }
    });
    this.jobs.every('expired bans', 30 * SECOND, () => moderation.liftExpiredBans());
    this.jobs.every('birthdays', 5 * MINUTE, () => birthdays.announce());
    this.jobs.every('retention', 60 * MINUTE, () => data.applyRetention());
    this.jobs.every('channel snapshots', 6 * 60 * MINUTE, async () => {
      for (const guild of client.guilds.cache.values()) {
        if (guild.available && policy.isAuthorized(guild.id)) await snapshots.take(guild, 'SCHEDULED', null);
      }
    });
    if (integrations.gatus?.checksIn) {
      this.jobs.every('Gatus check-in', 5 * MINUTE, () => this.checkIn());
    }
    if (integrations.jellystat) {
      this.jobs.every('watch history', 15 * MINUTE, () => this.tolerate(jellyfin.syncAll()));
    }
    if (integrations.jellyfin) {
      this.jobs.every('Jellyfin arrivals', 10 * MINUTE, () => this.tolerate(jellyfin.announceArrivals()));
    }
  }

  /** Tells Gatus that the bot works, which takes Discord and the database. */
  async checkIn(): Promise<void> {
    const { client, db, integrations } = this.ctx;
    if (!client.isReady()) return;
    await db.$queryRaw`SELECT 1`;
    if (integrations.gatus) await this.tolerate(integrations.gatus.checkIn());
  }

  /** Home servers restart. The next run catches up, so an outage is not an error of the bot. */
  private async tolerate(work: Promise<void>): Promise<void> {
    await work.catch((err: unknown) => {
      if (!(err instanceof IntegrationError)) throw err;
      this.ctx.logger.warn({ err }, 'A connected service did not answer');
    });
  }

  /** Stops taking in events, then writes everything that is still in memory. */
  async stop(): Promise<void> {
    const { client, pipeline, sessions, publisher, observation, buffers, logger } = this.ctx;
    await this.jobs.stop();
    await observation
      .beat()
      .catch((err: unknown) => logger.warn({ err }, 'Could not store the last heartbeat'));
    await this.dispatcher.settle();
    await pipeline.settle();
    await publisher.flush();
    // From here on, losing the connection is intended.
    client.removeAllListeners('shardReconnecting');
    client.removeAllListeners('shardDisconnect');
    await client.destroy();
    sessions.interrupt();
    await Promise.all(buffers.map((buffer) => buffer.close()));
  }

  private async listen(): Promise<void> {
    const { client, errors, logger, observation, presence } = this.ctx;
    const events = await loadDefinitions((file) => file.startsWith('events/'), isGatewayEvent);
    for (const event of events) {
      client.on(event.name, (...args) => {
        (async () => event.execute(this.ctx, ...args))().catch((error: unknown) =>
          errors.report(`event:${event.name}`, error),
        );
      });
    }
    client.on('interactionCreate', (interaction) => {
      this.dispatcher
        .dispatch(interaction)
        .catch((error: unknown) => errors.report('interaction', error, interaction.guildId ?? undefined));
    });
    // A READY from the gateway means a new session. discord.js has no public event for it.
    client.ws.on(GatewayDispatchEvents.Ready, () => {
      observation.connectionRenewed();
      presence.apply();
    });
    client.rest.on(RESTEvents.RateLimited, ({ route, method, timeToReset, global }) =>
      logger.warn({ route, method, timeToReset, global }, 'Waiting for a Discord rate limit'),
    );
  }
}
