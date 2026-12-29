import { PermissionsBitField, type Guild, type GuildMember, type Role } from 'discord.js';
import { listPermissions } from '../../core/access.js';
import { UserError } from '../../core/errors.js';

const DANGEROUS = new PermissionsBitField([
  'Administrator',
  'ManageGuild',
  'ManageRoles',
  'ManageChannels',
  'ManageWebhooks',
  'ManageMessages',
  'ManageThreads',
  'ManageNicknames',
  'ModerateMembers',
  'KickMembers',
  'BanMembers',
  'MentionEveryone',
  'ViewAuditLog',
]);

/** Refuses roles that members must not be able to get by themselves. */
export function assertSelfAssignable(guild: Guild, role: Role, admin?: GuildMember): void {
  if (role.id === guild.roles.everyone.id) throw new UserError('Everyone has that role already.');
  if (role.managed)
    throw new UserError(`${role.toString()} belongs to an app or to boosting, so I cannot give it out.`);
  const risky = role.permissions.toArray().filter((name) => DANGEROUS.has(name));
  if (risky.length > 0) {
    throw new UserError(
      `${role.toString()} grants ${listPermissions(risky)}. Members must not be able to pick it.`,
    );
  }
  if (!role.editable)
    throw new UserError(`My highest role must be above ${role.toString()} for me to give it out.`);
  if (admin && admin.id !== guild.ownerId && admin.roles.highest.comparePositionTo(role) <= 0) {
    throw new UserError(`Your highest role must be above ${role.toString()}.`);
  }
}
