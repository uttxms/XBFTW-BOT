import {
  PermissionsBitField,
  type GuildBasedChannel,
  type GuildMember,
  type PermissionResolvable,
  type PermissionsString,
} from 'discord.js';
import type { AccessRules } from './command.js';
import { UserError } from './errors.js';

/** The single place that decides who may use a command, button, menu or modal. */
export class AccessControl {
  constructor(private readonly ownerIds: ReadonlySet<string>) {}

  isOwner(userId: string): boolean {
    return this.ownerIds.has(userId);
  }

  /** Returns why access is refused, or null when it is allowed. */
  refusal(rules: AccessRules, userId: string, memberPermissions: PermissionsBitField | null): string | null {
    if (rules.ownerOnly && !this.isOwner(userId)) return 'Only the bot owner can use this.';
    const missing = missingPermissions(rules.permissions, memberPermissions);
    return missing.length > 0 ? `You need ${listPermissions(missing)} to use this.` : null;
  }
}

export function missingPermissions(
  required: PermissionResolvable[] | undefined,
  held: Readonly<PermissionsBitField> | null,
): PermissionsString[] {
  if (!required?.length) return [];
  const needed = new PermissionsBitField(required);
  return held ? held.missing(needed) : needed.toArray();
}

/**
 * For commands that act on a channel other than the one they are used in. The dispatcher only knows what
 * the caller may do in the latter.
 */
export function assertAllowedIn(
  channel: GuildBasedChannel,
  member: GuildMember,
  required: PermissionResolvable[],
): void {
  const missing = missingPermissions(required, channel.permissionsFor(member));
  if (missing.length > 0) throw new UserError(`You need ${listPermissions(missing)} in <#${channel.id}>.`);
}

/** Permission names as the Discord app shows them, where a guild is called a server. */
export function listPermissions(permissions: PermissionsString[]): string {
  return permissions
    .map((name) => `**${name.replace(/(?<=[a-z])(?=[A-Z])/g, ' ').replace('Guild', 'Server')}**`)
    .join(', ');
}
