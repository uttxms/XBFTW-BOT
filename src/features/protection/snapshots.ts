import { createHash } from 'node:crypto';
import { ChannelType, type CategoryChildChannel, type Guild, type GuildChannel } from 'discord.js';
import { z } from 'zod';
import { isHidden, readOverwrites } from '../../core/channels.js';
import type { Database } from '../../core/database.js';
import { UserError } from '../../core/errors.js';
import type { ChannelSnapshot } from '../../generated/prisma/client.js';
import type { SnapshotReason } from '../../generated/prisma/enums.js';
import { unlockOverwrites } from './permissions.js';

const overwriteSchema = z.object({ id: z.string(), type: z.number(), allow: z.string(), deny: z.string() });
export const overwriteList = z.array(overwriteSchema);

const channelConfig = z.object({
  id: z.string(),
  name: z.string(),
  type: z.enum(ChannelType),
  parentId: z.string().nullable(),
  position: z.number(),
  topic: z.string().nullable(),
  nsfw: z.boolean(),
  slowmode: z.number(),
  bitrate: z.number().nullable(),
  userLimit: z.number().nullable(),
  overwrites: overwriteList,
});
export type ChannelConfig = z.infer<typeof channelConfig>;

const SCHEDULED_TO_KEEP = 30;

/** Reads the parts of a channel that can be restored. */
export function readChannel(channel: GuildChannel): ChannelConfig {
  const details = channel as GuildChannel & Partial<Record<string, unknown>>;
  const number = (value: unknown) => (typeof value === 'number' ? value : null);
  return {
    id: channel.id,
    name: channel.name,
    type: channel.type,
    parentId: channel.parentId,
    position: channel.rawPosition,
    topic: typeof details.topic === 'string' ? details.topic : null,
    nsfw: details.nsfw === true,
    slowmode: number(details.rateLimitPerUser) ?? 0,
    bitrate: number(details.bitrate),
    userLimit: number(details.userLimit),
    overwrites: readOverwrites(channel.permissionOverwrites),
  };
}

/** Channels as they are now, without threads and without those Discord hides from the bot. */
export function visibleChannels(guild: Guild): GuildChannel[] {
  return guild.channels.cache
    .filter((channel): channel is CategoryChildChannel => !channel.isThread() && !isHidden(channel))
    .map((channel) => channel);
}

export class SnapshotService {
  constructor(private readonly db: Database) {}

  /** Saves every visible channel. A scheduled snapshot is skipped when nothing changed since the last one. */
  async take(
    guild: Guild,
    reason: SnapshotReason,
    createdBy: string | null,
  ): Promise<ChannelSnapshot | null> {
    const locks = new Map(
      (await this.db.channelLock.findMany({ where: { guildId: guild.id } })).map((lock) => [
        lock.channelId,
        overwriteList.parse(lock.before),
      ]),
    );
    const visible = visibleChannels(guild);
    const channels = visible
      .map((channel) => {
        const config = readChannel(channel);
        // A lock is temporary, so the snapshot holds the permissions the channel will return to.
        const before = locks.get(channel.id);
        return before ? { ...config, overwrites: unlockOverwrites(config.overwrites, before) } : config;
      })
      .sort((a, b) => a.id.localeCompare(b.id));
    const hash = createHash('sha256').update(JSON.stringify(channels)).digest('hex');

    if (reason === 'SCHEDULED') {
      const latest = await this.db.channelSnapshot.findFirst({
        where: { guildId: guild.id },
        orderBy: { id: 'desc' },
        select: { hash: true },
      });
      if (latest?.hash === hash) return null;
    }
    const total = guild.channels.cache.filter((channel) => !channel.isThread()).size;
    const snapshot = await this.db.channelSnapshot.create({
      data: { guildId: guild.id, reason, createdBy, hash, channels, hiddenChannels: total - visible.length },
    });
    await this.prune(guild.id);
    return snapshot;
  }

  async list(guildId: string, take = 25) {
    return this.db.channelSnapshot.findMany({
      where: { guildId },
      orderBy: { id: 'desc' },
      take,
      omit: { channels: true },
    });
  }

  async read(guildId: string, id: number): Promise<{ snapshot: ChannelSnapshot; channels: ChannelConfig[] }> {
    const snapshot = await this.db.channelSnapshot.findFirst({ where: { id, guildId } });
    if (!snapshot) throw new UserError(`There is no snapshot #${id} in this server.`);
    return { snapshot, channels: z.array(channelConfig).parse(snapshot.channels) };
  }

  private async prune(guildId: string): Promise<void> {
    const old = await this.db.channelSnapshot.findMany({
      where: { guildId, reason: 'SCHEDULED', recoveries: { none: {} } },
      orderBy: { id: 'desc' },
      skip: SCHEDULED_TO_KEEP,
      select: { id: true },
    });
    await this.db.channelSnapshot.deleteMany({ where: { id: { in: old.map(({ id }) => id) } } });
  }
}
