import { ChannelType, PermissionFlagsBits as P } from 'discord.js';
import { describe, expect, it } from 'vitest';
import type { Overwrite } from '../../src/core/channels.js';
import {
  lockOverwrites,
  sameOverwrites,
  unlockOverwrites,
} from '../../src/features/protection/permissions.js';
import { planRecovery } from '../../src/features/protection/recovery-service.js';
import type { ChannelConfig } from '../../src/features/protection/snapshots.js';

const entry = (id: string, allow = 0n, deny = 0n, type = 0): Overwrite => ({
  id,
  type,
  allow: String(allow),
  deny: String(deny),
});
const ids = { everyone: 'everyone', bot: 'bot', staff: new Set(['mods']) };
const find = (list: Overwrite[], id: string) => list.find((item) => item.id === id);

describe('channel locks', () => {
  const before = [
    entry('everyone', P.ViewChannel, P.AttachFiles),
    entry('mods', P.SendMessages | P.ManageMessages),
    entry('vip', P.SendMessages | P.EmbedLinks),
    entry('muted', 0n, P.SendMessages),
  ];

  it('stops everyone except staff from writing', () => {
    const locked = lockOverwrites(before, ids);
    expect(BigInt(find(locked, 'everyone')!.deny) & P.SendMessages).toBe(P.SendMessages);
    expect(BigInt(find(locked, 'vip')!.allow)).toBe(P.EmbedLinks);
    expect(find(locked, 'mods')).toEqual(before[1]);
    expect(BigInt(find(locked, 'bot')!.allow)).toBe(P.SendMessages);
  });

  it('keeps permissions that have nothing to do with talking', () => {
    const everyone = find(lockOverwrites(before, ids), 'everyone')!;
    expect(BigInt(everyone.allow)).toBe(P.ViewChannel);
    expect(BigInt(everyone.deny) & P.AttachFiles).toBe(P.AttachFiles);
  });

  it('restores exactly what was there', () => {
    expect(sameOverwrites(unlockOverwrites(lockOverwrites(before, ids), before), before)).toBe(true);
    expect(unlockOverwrites(lockOverwrites([], ids), [])).toEqual([]);
  });

  it('keeps other changes that admins made during the lock', () => {
    const locked = lockOverwrites(before, ids).filter(({ id }) => id !== 'muted');
    locked.push(entry('newrole', P.ViewChannel));
    const restored = unlockOverwrites(locked, before);
    expect(find(restored, 'newrole')).toEqual(entry('newrole', P.ViewChannel));
    expect(find(restored, 'vip')).toEqual(before[2]);
  });
});

describe('recovery plans', () => {
  const channel = (id: string, extra: Partial<ChannelConfig> = {}): ChannelConfig => ({
    id,
    name: id,
    type: ChannelType.GuildText,
    parentId: null,
    position: 0,
    topic: null,
    nsfw: false,
    slowmode: 0,
    bitrate: null,
    userLimit: null,
    overwrites: [],
    ...extra,
  });
  const context = { roleIds: new Set(['mods']), hiddenIds: new Set<string>() };

  it('finds changed, missing and new channels', () => {
    const plan = planRecovery(
      [channel('a'), channel('b', { topic: 'Rules' }), channel('gone')],
      [channel('a', { position: 9 }), channel('b', { topic: 'Hacked', name: 'x' }), channel('new')],
      context,
    );
    expect(plan.changed.map(({ saved, fields }) => [saved.id, fields])).toEqual([['b', ['name', 'topic']]]);
    expect(plan.missing.map(({ id }) => id)).toEqual(['gone']);
    expect(plan.extra).toBe(1);
  });

  it('leaves out permissions of deleted roles', () => {
    const saved = channel('a', { overwrites: [entry('mods', 1n), entry('deleted', 1n)] });
    expect(
      planRecovery([saved], [channel('a', { overwrites: [entry('mods', 1n)] })], context).changed,
    ).toEqual([]);
  });

  it('never treats a hidden channel as deleted', () => {
    const plan = planRecovery([channel('secret')], [], { ...context, hiddenIds: new Set(['secret']) });
    expect(plan).toMatchObject({ missing: [], changed: [], hidden: 1 });
  });
});
