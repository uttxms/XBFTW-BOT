import type { Client, Guild, GuildMember, GuildTextBasedChannel, PermissionsString, User } from 'discord.js';
import { listPermissions } from '../../core/access.js';
import { UserError, type ErrorReporter } from '../../core/errors.js';
import { DAY_MS, formatDuration } from '../../core/time.js';
import { embed, truncate } from '../../core/ui.js';
import type { ModerationCase } from '../../generated/prisma/client.js';
import type { CaseSource, CaseType } from '../../generated/prisma/enums.js';
import type { JsonObject } from '../../pipeline/events.js';
import type { EventPipeline } from '../../pipeline/pipeline.js';
import type { SettingsService } from '../../services/settings.js';
import type { CaseRepository } from './case-repository.js';

export const MAX_TIMEOUT_MS = 28 * DAY_MS;

export const MEMBER_ACTIONS = ['WARN', 'NOTE', 'TIMEOUT', 'UNTIMEOUT', 'KICK', 'BAN', 'UNBAN'] as const;
export type MemberAction = (typeof MEMBER_ACTIONS)[number];

const REQUIRED: Record<MemberAction, PermissionsString> = {
  WARN: 'ModerateMembers',
  NOTE: 'ModerateMembers',
  TIMEOUT: 'ModerateMembers',
  UNTIMEOUT: 'ModerateMembers',
  KICK: 'KickMembers',
  BAN: 'BanMembers',
  UNBAN: 'BanMembers',
};
/** What the bot itself needs. Warnings and notes only touch the database. */
const BOT_REQUIRED: Partial<Record<MemberAction, PermissionsString>> = {
  TIMEOUT: 'ModerateMembers',
  UNTIMEOUT: 'ModerateMembers',
  KICK: 'KickMembers',
  BAN: 'BanMembers',
  UNBAN: 'BanMembers',
};

const PAST_TENSE: Record<MemberAction, string> = {
  WARN: 'warned',
  NOTE: 'noted',
  TIMEOUT: 'timed out',
  UNTIMEOUT: 'released from timeout',
  KICK: 'kicked',
  BAN: 'banned',
  UNBAN: 'unbanned',
};
export const pastTense = (action: MemberAction): string => PAST_TENSE[action];

export interface MemberActionRequest {
  guild: Guild;
  action: MemberAction;
  target: User;
  /** The moderator, or null when the bot acts by its own rules. */
  moderator: GuildMember | null;
  reason: string;
  source: CaseSource;
  durationMs?: number;
  deleteMessageSeconds?: number;
}

export interface MemberActionResult {
  record: ModerationCase;
  notified: boolean;
  escalation: { action: MemberAction; record?: ModerationCase; failure?: string } | null;
}

/** Performs every moderation action and records it as a numbered case. */
export class ModerationService {
  constructor(
    private readonly client: Client<true>,
    readonly cases: CaseRepository,
    private readonly settings: SettingsService,
    private readonly pipeline: EventPipeline,
    private readonly errors: ErrorReporter,
  ) {}

  async act(request: MemberActionRequest): Promise<MemberActionResult> {
    const { guild, action, target, moderator, source, durationMs } = request;
    const member = await guild.members.fetch(target.id).catch(() => null);
    this.assertAllowed(request, member);

    // Someone who is removed no longer shares a server with the bot, so tell them first.
    const notified = action !== 'NOTE' && member ? await this.notify(request) : false;

    const record = await this.runCase(
      {
        guildId: guild.id,
        type: action,
        source,
        targetId: target.id,
        moderatorId: moderator?.id ?? this.client.user.id,
        reason: request.reason,
        details: {
          targetName: target.username,
          ...(durationMs && { durationSeconds: Math.round(durationMs / 1000) }),
        },
        expiresAt: action === 'BAN' && durationMs ? new Date(Date.now() + durationMs) : null,
      },
      async (auditReason) => {
        switch (action) {
          case 'WARN':
          case 'NOTE':
            return;
          case 'TIMEOUT':
            await member!.timeout(durationMs!, auditReason);
            return;
          case 'UNTIMEOUT':
            await member!.timeout(null, auditReason);
            return;
          case 'KICK':
            await member!.kick(auditReason);
            return;
          case 'BAN':
            await guild.members.ban(target.id, {
              reason: auditReason,
              deleteMessageSeconds: request.deleteMessageSeconds ?? 0,
            });
            return;
          case 'UNBAN':
            await guild.bans.remove(target.id, auditReason);
        }
      },
    );
    if (action === 'BAN' || action === 'UNBAN') {
      await this.cases.clearBanTimers(guild.id, target.id, action === 'BAN' ? record.number : 0);
    }
    const escalation = action === 'WARN' ? await this.escalate(request) : null;
    return { record, notified, escalation };
  }

  /** Records a case around an action, so that a failure is on record as well. */
  async runCase(
    input: {
      guildId: string;
      type: CaseType;
      source: CaseSource;
      targetId: string | null;
      moderatorId: string;
      reason: string;
      details?: JsonObject;
      expiresAt?: Date | null;
    },
    action: (auditReason: string) => Promise<JsonObject | void>,
  ): Promise<ModerationCase> {
    const pending = await this.cases.create({ ...input, details: input.details ?? {} });
    const { guildId } = input;
    let outcome: JsonObject | void;
    try {
      outcome = await action(
        truncate(`[Case ${pending.number} by ${input.moderatorId}] ${input.reason}`, 512),
      );
    } catch (error) {
      await this.cases.setStatus(guildId, pending.number, 'FAILED');
      throw error;
    }
    const record = await this.cases.setStatus(guildId, pending.number, 'APPLIED', {
      ...input.details,
      ...outcome,
    });
    this.publishCase(record);
    return record;
  }

  publishCase(record: ModerationCase): void {
    const isChannel = ['PURGE', 'SLOWMODE', 'LOCK', 'UNLOCK'].includes(record.type);
    this.pipeline.publish({
      type: 'moderation.case',
      id: String(record.number),
      guildId: record.guildId,
      userId: isChannel ? null : record.targetId,
      actorId: record.moderatorId,
      channelId: isChannel ? record.targetId : null,
      occurredAt: record.createdAt,
      data: {
        case: record.number,
        action: record.type,
        reason: record.reason,
        source: record.source,
        ...(record.details as JsonObject),
      },
    });
  }

  /** Deletes recent messages that match. Discord does not bulk delete messages older than 14 days. */
  async purge(
    channel: GuildTextBasedChannel,
    options: { limit: number; userId?: string; contains?: string; botsOnly?: boolean },
  ): Promise<number> {
    const text = options.contains?.toLowerCase();
    const oldest = Date.now() - 14 * DAY_MS + 60_000;
    let before: string | undefined;
    let deleted = 0;
    // Look through at most 1000 messages for matches.
    for (let page = 0; page < 10 && deleted < options.limit; page++) {
      const batch = await channel.messages.fetch({ limit: 100, ...(before && { before }) });
      if (batch.size === 0) break;
      before = batch.lastKey();
      const matching = batch
        .filter(
          (message) =>
            !message.pinned &&
            message.createdTimestamp > oldest &&
            (!options.userId || message.author.id === options.userId) &&
            (!options.botsOnly || message.author.bot) &&
            (!text || message.content.toLowerCase().includes(text)),
        )
        .first(options.limit - deleted);
      if (matching.length > 0) deleted += (await channel.bulkDelete(matching, true)).size;
      if (batch.size < 100 || (batch.last()?.createdTimestamp ?? 0) < oldest) break;
    }
    return deleted;
  }

  /** Lifts temporary bans that have run out. */
  async liftExpiredBans(): Promise<void> {
    for (const ban of await this.cases.expiredBans(new Date())) {
      const guild = this.client.guilds.cache.get(ban.guildId);
      if (!guild?.available || !ban.targetId) continue;
      try {
        await this.act({
          guild,
          action: 'UNBAN',
          target: await this.client.users.fetch(ban.targetId),
          moderator: null,
          reason: `The temporary ban from case #${ban.number} ended`,
          source: 'SYSTEM',
        });
      } catch (error) {
        const stillBanned = await guild.bans.fetch({ user: ban.targetId, force: true }).catch(() => null);
        if (stillBanned) this.errors.report('moderation:expired-ban', error, ban.guildId);
        else await this.cases.clearBanTimers(ban.guildId, ban.targetId);
      }
    }
  }

  private assertAllowed(request: MemberActionRequest, member: GuildMember | null): void {
    const { guild, action, target, moderator, durationMs } = request;
    const me = guild.members.me;
    if (moderator && !moderator.permissions.has(REQUIRED[action])) {
      throw new UserError(`You need ${listPermissions([REQUIRED[action]])} to do that.`);
    }
    const needed = BOT_REQUIRED[action];
    if (needed && !me?.permissions.has(needed)) {
      throw new UserError(`I need ${listPermissions([needed])} to do that.`);
    }
    if (['TIMEOUT', 'UNTIMEOUT', 'KICK', 'WARN'].includes(action) && !member) {
      throw new UserError('That person is not in this server.');
    }
    if (action === 'TIMEOUT' && (!durationMs || durationMs > MAX_TIMEOUT_MS)) {
      throw new UserError('A timeout can last up to 28 days.');
    }
    if (action === 'NOTE' || action === 'UNBAN') return;

    if (target.id === moderator?.id) throw new UserError('You cannot do that to yourself.');
    if (target.id === this.client.user.id) throw new UserError('I cannot do that to myself.');
    if (target.id === guild.ownerId) throw new UserError('Nobody can do that to the server owner.');
    if (!member) return;
    if (
      moderator &&
      moderator.id !== guild.ownerId &&
      moderator.roles.highest.comparePositionTo(member.roles.highest) <= 0
    ) {
      throw new UserError('Your highest role must be above theirs.');
    }
    if (needed && me && me.roles.highest.comparePositionTo(member.roles.highest) <= 0) {
      throw new UserError('My highest role must be above theirs. Move my role up in the server settings.');
    }
    if (action === 'TIMEOUT' && member.permissions.has('Administrator')) {
      throw new UserError('Discord does not allow timeouts for administrators.');
    }
  }

  private async notify({ guild, action, target, reason, durationMs }: MemberActionRequest): Promise<boolean> {
    if (!this.settings.get(guild.id).moderation.dmTargets || target.bot) return false;
    const duration = durationMs ? ` for ${formatDuration(durationMs / 1000)}` : '';
    try {
      await target.send({
        embeds: [
          embed(
            'warning',
            `You were ${pastTense(action)} in ${guild.name}${duration}`,
            `**Reason:** ${reason}`,
          ),
        ],
      });
      return true;
    } catch {
      // Closed direct messages are normal and must not stop the action.
      return false;
    }
  }

  private async escalate(request: MemberActionRequest): Promise<MemberActionResult['escalation']> {
    const { guild, target } = request;
    for (const rule of this.settings.get(guild.id).moderation.escalation) {
      const since = new Date(Date.now() - rule.withinDays * DAY_MS);
      if ((await this.cases.countWarnings(guild.id, target.id, since)) !== rule.warnings) continue;
      const action = rule.action.toUpperCase() as MemberAction;
      try {
        const { record } = await this.act({
          guild,
          action,
          target,
          moderator: null,
          reason: `Reached ${rule.warnings} warnings within ${rule.withinDays} days`,
          source: 'ESCALATION',
          ...(rule.action === 'timeout' && { durationMs: rule.minutes * 60_000 }),
        });
        return { action, record };
      } catch (error) {
        if (!(error instanceof UserError)) this.errors.report('moderation:escalation', error, guild.id);
        return { action, failure: error instanceof UserError ? error.message : 'Discord refused it.' };
      }
    }
    return null;
  }
}
