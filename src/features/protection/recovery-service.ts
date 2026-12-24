import {
  ChannelType,
  type Guild,
  type GuildChannel,
  type GuildChannelCreateOptions,
  type GuildMember,
} from 'discord.js';
import { isHidden } from '../../core/channels.js';
import type { Database } from '../../core/database.js';
import { UserError } from '../../core/errors.js';
import type { Logger } from '../../core/logger.js';
import type { ModerationCase } from '../../generated/prisma/client.js';
import type { SettingsService } from '../../services/settings.js';
import type { ModerationService } from '../moderation/moderation-service.js';
import { toOverwriteData, type LockService } from './lock-service.js';
import { sameOverwrites } from './permissions.js';
import { readChannel, visibleChannels, type ChannelConfig, type SnapshotService } from './snapshots.js';

/** More missing channels than this need a second, separate request. */
export const MAX_RECREATED = 25;
const REQUEST_LIFETIME_MS = 24 * 60 * 60_000;

type Field = 'name' | 'parentId' | 'topic' | 'nsfw' | 'slowmode' | 'bitrate' | 'userLimit' | 'overwrites';
const FIELDS: Record<Field, string> = {
  name: 'name',
  parentId: 'category',
  topic: 'topic',
  nsfw: 'age restriction',
  slowmode: 'slowmode',
  bitrate: 'bitrate',
  userLimit: 'user limit',
  overwrites: 'permissions',
};

export interface RecoveryPlan {
  changed: Array<{ saved: ChannelConfig; fields: Field[] }>;
  missing: ChannelConfig[];
  /** Exist now but not in the snapshot. Never touched. */
  extra: number;
  /** Exist, but Discord hides them from the bot. */
  hidden: number;
}

export interface RecoveryOutcome {
  record: ModerationCase;
  restored: number;
  recreated: number;
  failed: string[];
}

/** Compares a snapshot with the server as it is now. Positions are ignored, because any reorder shifts them. */
export function planRecovery(
  saved: ChannelConfig[],
  current: ChannelConfig[],
  context: { roleIds: ReadonlySet<string>; hiddenIds: ReadonlySet<string> },
): RecoveryPlan {
  const now = new Map(current.map((channel) => [channel.id, channel]));
  const savedIds = new Set(saved.map((channel) => channel.id));
  const plan: RecoveryPlan = {
    changed: [],
    missing: [],
    extra: current.filter((channel) => !savedIds.has(channel.id)).length,
    hidden: 0,
  };
  for (const channel of saved) {
    // Permissions for deleted roles cannot be restored, and Discord would refuse the whole channel.
    const target = {
      ...channel,
      overwrites: channel.overwrites.filter(({ type, id }) => type === 1 || context.roleIds.has(id)),
    };
    const existing = now.get(channel.id);
    if (context.hiddenIds.has(channel.id)) plan.hidden++;
    else if (!existing) plan.missing.push(target);
    else {
      const fields = (Object.keys(FIELDS) as Field[]).filter((field) =>
        field === 'overwrites'
          ? !sameOverwrites(existing.overwrites, target.overwrites)
          : existing[field] !== target[field],
      );
      if (fields.length > 0) plan.changed.push({ saved: target, fields });
    }
  }
  return plan;
}

export const describeFields = (fields: Field[]): string => fields.map((field) => FIELDS[field]).join(', ');

/** Restores channels from a snapshot after an administrator approves the exact list of changes. */
export class RecoveryService {
  constructor(
    private readonly db: Database,
    private readonly snapshots: SnapshotService,
    private readonly locks: LockService,
    private readonly moderation: ModerationService,
    private readonly settings: SettingsService,
    private readonly logger: Logger,
  ) {}

  async request(guild: Guild, snapshotId: number, recreate: boolean, requestedBy: string) {
    const plan = await this.plan(guild, snapshotId);
    if (recreate && plan.missing.length > MAX_RECREATED) {
      throw new UserError(
        `${plan.missing.length} channels are missing. To avoid rebuilding a server by mistake, I recreate at ` +
          `most ${MAX_RECREATED} at a time. Restore settings only, or pick a more recent snapshot.`,
      );
    }
    if (plan.changed.length === 0 && (!recreate || plan.missing.length === 0)) {
      return { plan, request: null };
    }
    const request = await this.db.recoveryRequest.create({
      data: { guildId: guild.id, snapshotId, recreate, requestedBy },
    });
    return { plan, request };
  }

  async reject(guildId: string, id: number, decidedBy: string): Promise<void> {
    const { count } = await this.db.recoveryRequest.updateMany({
      where: { id, guildId, status: 'PENDING' },
      data: { status: 'REJECTED', decidedBy, decidedAt: new Date() },
    });
    if (count === 0) throw new UserError('This request was decided already.');
  }

  /** Runs an approved request. The plan is made again, so changes since the request are respected. */
  async approve(guild: Guild, id: number, approver: GuildMember): Promise<RecoveryOutcome> {
    if ((await this.locks.lockCount(guild.id)) > 0) {
      throw new UserError('Some channels are locked. Lift the lockdown and unlock them before a recovery.');
    }
    // Claiming the request in one statement keeps two approvals from running it twice.
    const { count } = await this.db.recoveryRequest.updateMany({
      where: {
        id,
        guildId: guild.id,
        status: 'PENDING',
        requestedAt: { gt: new Date(Date.now() - REQUEST_LIFETIME_MS) },
      },
      data: { status: 'RUNNING', decidedBy: approver.id, decidedAt: new Date() },
    });
    if (count === 0) throw new UserError('This request was decided already or is over a day old.');
    const request = await this.db.recoveryRequest.findUniqueOrThrow({ where: { id } });

    const backup = await this.snapshots.take(guild, 'PRE_RECOVERY', approver.id);
    const plan = await this.plan(guild, request.snapshotId);
    const failed: string[] = [];
    let restored = 0;
    let recreated = 0;
    const record = await this.moderation.runCase(
      {
        guildId: guild.id,
        type: 'RECOVERY',
        source: 'COMMAND',
        targetId: null,
        moderatorId: approver.id,
        reason: `Restored channels from snapshot #${request.snapshotId}`,
        details: { requestedBy: `<@${request.requestedBy}>` },
      },
      async (auditReason) => {
        const newIds = new Map<string, string>();
        if (request.recreate) {
          // Categories first, so that their channels can be put back inside.
          const ordered = plan.missing
            .slice(0, MAX_RECREATED)
            .sort((a, b) => Number(isCategory(b)) - Number(isCategory(a)) || a.position - b.position);
          for (const channel of ordered) {
            try {
              newIds.set(channel.id, await this.recreate(guild, channel, newIds, auditReason));
              recreated++;
            } catch (err) {
              this.logger.warn({ err, channel: channel.name }, 'Could not recreate a channel');
              failed.push(`#${channel.name}`);
            }
          }
        }
        for (const { saved, fields } of plan.changed) {
          try {
            await this.restore(guild, saved, fields, newIds, auditReason);
            restored++;
          } catch (err) {
            this.logger.warn({ err, channelId: saved.id }, 'Could not restore a channel');
            failed.push(`<#${saved.id}>`);
          }
        }
        await this.followRecreatedChannels(guild.id, approver.id, newIds);
        return { restored, recreated, failed: failed.length, backupSnapshot: backup?.id ?? null };
      },
    );
    await this.db.recoveryRequest.update({
      where: { id },
      data: { status: 'COMPLETED', result: { restored, recreated, failed, case: record.number } },
    });
    return { record, restored, recreated, failed };
  }

  private async plan(guild: Guild, snapshotId: number): Promise<RecoveryPlan> {
    const { channels } = await this.snapshots.read(guild.id, snapshotId);
    return planRecovery(channels, visibleChannels(guild).map(readChannel), {
      roleIds: new Set(guild.roles.cache.keys()),
      hiddenIds: new Set(guild.channels.cache.filter((c) => !c.isThread() && isHidden(c)).keys()),
    });
  }

  private async restore(
    guild: Guild,
    saved: ChannelConfig,
    fields: Field[],
    newIds: Map<string, string>,
    reason: string,
  ): Promise<void> {
    const channel = guild.channels.cache.get(saved.id);
    if (!channel || channel.isThread()) throw new Error('The channel is gone');
    const parent = this.parentOf(guild, saved, newIds);
    await (channel as GuildChannel).edit({
      reason,
      ...(fields.includes('name') && { name: saved.name }),
      ...(fields.includes('parentId') && parent !== undefined && { parent, lockPermissions: false }),
      ...(fields.includes('topic') && { topic: saved.topic }),
      ...(fields.includes('nsfw') && { nsfw: saved.nsfw }),
      ...(fields.includes('slowmode') && { rateLimitPerUser: saved.slowmode }),
      ...(fields.includes('bitrate') && saved.bitrate !== null && { bitrate: saved.bitrate }),
      ...(fields.includes('userLimit') && saved.userLimit !== null && { userLimit: saved.userLimit }),
      ...(fields.includes('overwrites') && { permissionOverwrites: toOverwriteData(saved.overwrites) }),
    });
  }

  private async recreate(
    guild: Guild,
    saved: ChannelConfig,
    newIds: Map<string, string>,
    reason: string,
  ): Promise<string> {
    const parent = this.parentOf(guild, saved, newIds);
    const created = await guild.channels.create({
      name: saved.name,
      type: saved.type as GuildChannelCreateOptions['type'],
      position: saved.position,
      permissionOverwrites: toOverwriteData(saved.overwrites),
      reason,
      ...(parent && { parent }),
      ...(saved.topic && { topic: saved.topic }),
      ...(saved.nsfw && { nsfw: true }),
      ...(saved.slowmode > 0 && { rateLimitPerUser: saved.slowmode }),
      ...(saved.bitrate !== null && { bitrate: Math.min(saved.bitrate, guild.maximumBitrate) }),
      ...(saved.userLimit !== null && { userLimit: saved.userLimit }),
    } as GuildChannelCreateOptions);
    return created.id;
  }

  /** The category to use: the original, its replacement, or undefined when it no longer exists. */
  private parentOf(
    guild: Guild,
    saved: ChannelConfig,
    newIds: Map<string, string>,
  ): string | null | undefined {
    if (!saved.parentId) return null;
    const id = newIds.get(saved.parentId) ?? saved.parentId;
    return guild.channels.cache.has(id) || newIds.has(saved.parentId) ? id : undefined;
  }

  /** A recreated channel has a new id. Settings that named the old one now name the new one. */
  private async followRecreatedChannels(guildId: string, actorId: string, newIds: Map<string, string>) {
    const before = JSON.stringify(this.settings.get(guildId));
    let after = before;
    for (const [old, now] of newIds) after = after.replaceAll(`"${old}"`, `"${now}"`);
    if (after === before) return;
    await this.settings.update(guildId, actorId, 'Settings now point to recreated channels', (draft) => {
      Object.assign(draft, JSON.parse(after));
    });
  }
}

const isCategory = (channel: ChannelConfig): boolean => channel.type === ChannelType.GuildCategory;
