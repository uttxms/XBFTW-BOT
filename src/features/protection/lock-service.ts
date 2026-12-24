import type { PermissionsBitField } from 'discord.js';
import {
  ChannelType,
  OverwriteType,
  type Guild,
  type GuildChannel,
  type GuildMember,
  type OverwriteData,
} from 'discord.js';
import { readOverwrites, type Overwrite } from '../../core/channels.js';
import type { Database } from '../../core/database.js';
import { UserError } from '../../core/errors.js';
import type { Logger } from '../../core/logger.js';
import type { ModerationCase } from '../../generated/prisma/client.js';
import type { ModerationService } from '../moderation/moderation-service.js';
import { lockOverwrites, unlockOverwrites } from './permissions.js';
import { overwriteList, visibleChannels, type SnapshotService } from './snapshots.js';

export const LOCKABLE_CHANNELS = [
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
  ChannelType.GuildVoice,
  ChannelType.GuildStageVoice,
  ChannelType.GuildForum,
  ChannelType.GuildMedia,
] as const;

const STAFF_PERMISSIONS = [
  'Administrator',
  'ManageGuild',
  'ManageChannels',
  'ManageMessages',
  'ModerateMembers',
] as const;

export interface LockdownResult {
  record: ModerationCase;
  changed: number;
  failed: string[];
}

export function toOverwriteData(overwrites: Overwrite[]): OverwriteData[] {
  return overwrites.map(({ id, type, allow, deny }) => ({
    id,
    type: type === 1 ? OverwriteType.Member : OverwriteType.Role,
    allow: BigInt(allow),
    deny: BigInt(deny),
  }));
}

/** Locks channels and gives them back exactly as they were. */
export class LockService {
  private readonly busy = new Set<string>();

  constructor(
    private readonly db: Database,
    private readonly moderation: ModerationService,
    private readonly snapshots: SnapshotService,
    private readonly logger: Logger,
  ) {}

  async lock(channel: GuildChannel, moderator: GuildMember, reason: string): Promise<ModerationCase> {
    const existing = await this.db.channelLock.findUnique({
      where: { guildId_channelId: { guildId: channel.guildId, channelId: channel.id } },
    });
    if (existing) throw new UserError('That channel is locked already.');
    return this.moderation.runCase(
      this.channelCase('LOCK', channel, moderator, reason),
      async (auditReason) => {
        if (!(await this.lockOne(channel, moderator.id, auditReason, null))) {
          throw new UserError('That channel is locked already.');
        }
      },
    );
  }

  async unlock(channel: GuildChannel, moderator: GuildMember, reason: string): Promise<ModerationCase> {
    const lock = await this.db.channelLock.findUnique({
      where: { guildId_channelId: { guildId: channel.guildId, channelId: channel.id } },
    });
    if (!lock) throw new UserError('I did not lock that channel.');
    return this.moderation.runCase(this.channelCase('UNLOCK', channel, moderator, reason), (auditReason) =>
      this.unlockOne(channel, overwriteList.parse(lock.before), auditReason),
    );
  }

  async activeLockdown(guildId: string) {
    return this.db.lockdown.findFirst({
      where: { guildId, endedAt: null },
      include: { _count: { select: { locks: true } } },
    });
  }

  async lockCount(guildId: string): Promise<number> {
    return this.db.channelLock.count({ where: { guildId } });
  }

  /** Locks every channel the bot can manage. Channels that were locked one by one stay as they are. */
  async startLockdown(guild: Guild, moderator: GuildMember, reason: string): Promise<LockdownResult> {
    return this.exclusively(guild.id, async () => {
      if (await this.activeLockdown(guild.id)) throw new UserError('The server is in lockdown already.');
      const snapshot = await this.snapshots.take(guild, 'LOCKDOWN', moderator.id);
      const lockdown = await this.db.lockdown.create({
        data: { guildId: guild.id, reason, startedBy: moderator.id },
      });
      const channels = visibleChannels(guild).filter(isLockable);
      const failed: string[] = [];
      let changed = 0;
      const record = await this.moderation.runCase(
        {
          guildId: guild.id,
          type: 'LOCKDOWN',
          source: 'COMMAND',
          targetId: null,
          moderatorId: moderator.id,
          reason,
        },
        async (auditReason) => {
          await inParallel(channels, async (channel) => {
            try {
              if (await this.lockOne(channel, moderator.id, auditReason, lockdown.id)) changed++;
            } catch (err) {
              this.logger.warn({ err, channelId: channel.id }, 'Could not lock a channel');
              failed.push(channel.id);
            }
          });
          return { lockedChannels: changed, failedChannels: failed.length, snapshot: snapshot?.id ?? null };
        },
      );
      return { record, changed, failed };
    });
  }

  /** Unlocks what the lockdown locked. Can be run again for channels that failed. */
  async endLockdown(guild: Guild, moderator: GuildMember, reason: string): Promise<LockdownResult> {
    return this.exclusively(guild.id, async () => {
      const lockdown = await this.activeLockdown(guild.id);
      if (!lockdown) throw new UserError('The server is not in lockdown.');
      const locks = await this.db.channelLock.findMany({ where: { lockdownId: lockdown.id } });
      const failed: string[] = [];
      let changed = 0;
      const record = await this.moderation.runCase(
        {
          guildId: guild.id,
          type: 'LOCKDOWN_LIFT',
          source: 'COMMAND',
          targetId: null,
          moderatorId: moderator.id,
          reason,
        },
        async (auditReason) => {
          await inParallel(locks, async ({ channelId, before }) => {
            const channel = guild.channels.cache.get(channelId);
            try {
              if (channel && !channel.isThread()) {
                await this.unlockOne(channel, overwriteList.parse(before), auditReason);
                changed++;
              } else {
                await this.db.channelLock.deleteMany({ where: { guildId: guild.id, channelId } });
              }
            } catch (err) {
              this.logger.warn({ err, channelId }, 'Could not unlock a channel');
              failed.push(channelId);
            }
          });
          return { unlockedChannels: changed, failedChannels: failed.length };
        },
      );
      if (failed.length === 0) {
        await this.db.lockdown.update({
          where: { id: lockdown.id },
          data: { endedAt: new Date(), endedBy: moderator.id },
        });
      }
      return { record, changed, failed };
    });
  }

  private async lockOne(
    channel: GuildChannel,
    lockedBy: string,
    auditReason: string,
    lockdownId: number | null,
  ): Promise<boolean> {
    const { guild } = channel;
    const key = { guildId: guild.id, channelId: channel.id };
    const before = readOverwrites(channel.permissionOverwrites);
    // Stored first: if the process dies between the two steps, the original is still known.
    const stored = await this.db.channelLock.createMany({
      data: [{ ...key, before: before.map((entry) => ({ ...entry })), lockedBy, lockdownId }],
      skipDuplicates: true,
    });
    if (stored.count === 0) return false;
    try {
      const locked = lockOverwrites(before, {
        everyone: guild.roles.everyone.id,
        bot: channel.client.user.id,
        staff: staffRoleIds(guild),
      });
      await channel.permissionOverwrites.set(toOverwriteData(locked), auditReason);
    } catch (error) {
      await this.db.channelLock.delete({ where: { guildId_channelId: key } });
      throw error;
    }
    return true;
  }

  private async unlockOne(channel: GuildChannel, before: Overwrite[], auditReason: string): Promise<void> {
    const restored = unlockOverwrites(readOverwrites(channel.permissionOverwrites), before);
    await channel.permissionOverwrites.set(toOverwriteData(restored), auditReason);
    await this.db.channelLock.deleteMany({ where: { guildId: channel.guildId, channelId: channel.id } });
  }

  private channelCase(
    type: 'LOCK' | 'UNLOCK',
    channel: GuildChannel,
    moderator: GuildMember,
    reason: string,
  ) {
    return {
      guildId: channel.guildId,
      type,
      source: 'COMMAND',
      targetId: channel.id,
      moderatorId: moderator.id,
      reason,
    } as const;
  }

  private async exclusively<T>(guildId: string, action: () => Promise<T>): Promise<T> {
    if (this.busy.has(guildId)) throw new UserError('A lockdown is being started or lifted right now.');
    this.busy.add(guildId);
    try {
      return await action();
    } finally {
      this.busy.delete(guildId);
    }
  }
}

const isLockable = (channel: GuildChannel): boolean =>
  (LOCKABLE_CHANNELS as readonly ChannelType[]).includes(channel.type);

function staffRoleIds(guild: Guild): ReadonlySet<string> {
  const isStaff = (permissions: Readonly<PermissionsBitField>) =>
    STAFF_PERMISSIONS.some((permission) => permissions.has(permission));
  return new Set(
    guild.roles.cache
      .filter((role) => role.id !== guild.roles.everyone.id && isStaff(role.permissions))
      .map((role) => role.id),
  );
}

/** Five at a time keeps an emergency fast without filling the request queue. */
async function inParallel<T>(items: T[], action: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: 5 }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await action(item);
    }),
  );
}
