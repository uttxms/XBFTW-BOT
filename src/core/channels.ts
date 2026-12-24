import { ChannelFlagsBitField, type GuildBasedChannel, type PermissionOverwriteManager } from 'discord.js';

/**
 * Since November 2026 Discord sends channels the bot cannot see with a fake name and fake permissions.
 * Recording or restoring those values would corrupt logs and snapshots.
 */
export function isHidden(channel: Pick<GuildBasedChannel, 'flags'>): boolean {
  return channel.flags.has(ChannelFlagsBitField.Flags.ChannelObfuscated);
}

/** A permission overwrite in the plain form Discord's API uses. */
export interface Overwrite {
  id: string;
  /** 0 for a role, 1 for a member. */
  type: number;
  allow: string;
  deny: string;
}

export function readOverwrites(manager: PermissionOverwriteManager): Overwrite[] {
  return manager.cache
    .map((entry) => ({
      id: entry.id,
      type: entry.type,
      allow: entry.allow.bitfield.toString(),
      deny: entry.deny.bitfield.toString(),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}
