import { PermissionFlagsBits } from 'discord.js';
import type { Overwrite } from '../../core/channels.js';

/** Everything a member needs to talk. These are the only permissions a lock ever touches. */
export const LOCK_BITS =
  PermissionFlagsBits.SendMessages |
  PermissionFlagsBits.SendMessagesInThreads |
  PermissionFlagsBits.CreatePublicThreads |
  PermissionFlagsBits.CreatePrivateThreads |
  PermissionFlagsBits.AddReactions |
  PermissionFlagsBits.Connect |
  PermissionFlagsBits.Speak;

const ROLE = 0;
const MEMBER = 1;

const has = (entry: Overwrite): boolean => entry.allow !== '0' || entry.deny !== '0';

/**
 * Overwrites for a locked channel. @everyone is denied, and roles or members that were allowed to talk lose
 * that exception, unless they are staff. Every other permission stays as it is.
 */
export function lockOverwrites(
  current: Overwrite[],
  ids: { everyone: string; bot: string; staff: ReadonlySet<string> },
): Overwrite[] {
  const byId = new Map(current.map((entry) => [entry.id, entry]));
  const everyone = byId.get(ids.everyone) ?? { id: ids.everyone, type: ROLE, allow: '0', deny: '0' };
  const bot = byId.get(ids.bot) ?? { id: ids.bot, type: MEMBER, allow: '0', deny: '0' };
  byId.set(ids.everyone, {
    ...everyone,
    allow: String(BigInt(everyone.allow) & ~LOCK_BITS),
    deny: String(BigInt(everyone.deny) | LOCK_BITS),
  });
  for (const entry of current) {
    if (entry.id === ids.everyone || entry.id === ids.bot || ids.staff.has(entry.id)) continue;
    byId.set(entry.id, { ...entry, allow: String(BigInt(entry.allow) & ~LOCK_BITS) });
  }
  // Without its own exception the bot could no longer post logs or announce the end of the lock.
  const talk = PermissionFlagsBits.SendMessages;
  byId.set(ids.bot, {
    ...bot,
    allow: String(BigInt(bot.allow) | talk),
    deny: String(BigInt(bot.deny) & ~talk),
  });
  return [...byId.values()].filter(has);
}

/**
 * Gives back the talking permissions as they were before the lock. Changes that admins made to other
 * permissions during the lock are kept.
 */
export function unlockOverwrites(current: Overwrite[], before: Overwrite[]): Overwrite[] {
  const now = new Map(current.map((entry) => [entry.id, entry]));
  const old = new Map(before.map((entry) => [entry.id, entry]));
  const result: Overwrite[] = [];
  for (const id of new Set([...now.keys(), ...old.keys()])) {
    const entry = now.get(id);
    const original = old.get(id);
    const base = entry ?? original!;
    const restore = (kind: 'allow' | 'deny') =>
      String((BigInt(entry?.[kind] ?? '0') & ~LOCK_BITS) | (BigInt(original?.[kind] ?? '0') & LOCK_BITS));
    result.push({ id, type: base.type, allow: restore('allow'), deny: restore('deny') });
  }
  return result.filter(has);
}

export function sameOverwrites(a: Overwrite[], b: Overwrite[]): boolean {
  const normal = (list: Overwrite[]) =>
    list
      .filter(has)
      .map(({ id, allow, deny }) => `${id}:${allow}:${deny}`)
      .sort()
      .join();
  return normal(a) === normal(b);
}
