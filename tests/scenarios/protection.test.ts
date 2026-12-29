import { PermissionFlagsBits as P } from 'discord.js';
import { describe, expect, it } from 'vitest';
import {
  ALICE,
  BOB,
  GENERAL,
  GUILD,
  HIDDEN,
  LOUNGE,
  MOD,
  OWNER,
  STAFF_ROOM,
} from '../support/fake-discord.js';
import { useWorld } from '../support/world.js';

const world = useWorld();

type Overwrite = { id: string; allow: string; deny: string };
const overwrites = (id: string) => world.discord.channels.get(id)!.permission_overwrites as Overwrite[];
const everyoneMayWrite = (id: string) =>
  !(BigInt(overwrites(id).find((entry) => entry.id === GUILD)?.deny ?? 0) & P.SendMessages);
const picture = () =>
  structuredClone(
    [...world.discord.channels.values()].map((channel) => [channel.id, channel.permission_overwrites]),
  );

describe('locks', () => {
  it('locks one channel and gives back exactly what was there', async () => {
    const before = picture();
    const mod = world.as(MOD);
    expect((await mod.run('lock', { channel: GENERAL, reason: 'Argument' })).text).toContain(
      'Channel locked',
    );
    expect(everyoneMayWrite(GENERAL)).toBe(false);
    expect(everyoneMayWrite(LOUNGE)).toBe(true);
    await world.settle();
    expect((await mod.run('lock', { channel: GENERAL, reason: 'Again' })).text).toContain(
      'That did not work',
    );
    await mod.run('unlock', { channel: GENERAL, reason: 'Over' });
    expect(picture()).toEqual(before);
  });

  it('locks down every channel it can see, and restores all of them', async () => {
    const before = picture();
    const owner = world.as(OWNER);
    const question = await owner.run('lockdown start', { reason: 'Raid' });
    expect((await question.press('Cancel')).text).toContain('Nothing was changed');
    expect(picture()).toEqual(before);

    const started = await (await owner.run('lockdown start', { reason: 'Raid' })).press('Lock down');
    expect(started.text).toContain('4 channels locked');
    expect([GENERAL, STAFF_ROOM, LOUNGE].some(everyoneMayWrite)).toBe(false);
    expect(world.discord.requests.some(({ path }) => path === `/channels/${HIDDEN}`)).toBe(false);
    await world.settle();
    expect((await owner.run('lockdown status')).text).toMatch(/Lockdown active[^]*Raid[^]*4/);

    expect((await owner.run('lockdown lift', { reason: 'Over' })).text).toContain('4 channels restored');
    expect(picture()).toEqual(before);
    await world.settle();
    expect((await owner.run('lockdown status')).text).toContain('No lockdown');
  });

  it('names the channels that Discord refused, and still locks the rest', async () => {
    world.discord.refuse('PATCH', new RegExp(`^/channels/${LOUNGE}$`), 50_013);
    const started = await (
      await world.as(OWNER).run('lockdown start', { reason: 'Raid' })
    ).press('Lock down');
    expect(started.text).toContain('3 channels locked');
    expect(started.text).toContain(`I could not change: <#${LOUNGE}>`);
    expect(everyoneMayWrite(GENERAL)).toBe(false);
  });

  it('keeps a channel locked that was locked by hand before the lockdown', async () => {
    const owner = world.as(OWNER);
    await owner.run('lock', { channel: GENERAL, reason: 'Argument' });
    await world.settle();
    await (await owner.run('lockdown start', { reason: 'Raid' })).press('Lock down');
    await world.settle();
    await owner.run('lockdown lift', { reason: 'Over' });
    expect(everyoneMayWrite(GENERAL)).toBe(false);
    expect(everyoneMayWrite(LOUNGE)).toBe(true);
  });
});

describe('recovery', () => {
  const vandalize = async () => {
    world.discord.updateChannel(GENERAL, {
      name: 'hacked',
      topic: null,
      permission_overwrites: [{ id: GUILD, type: 0, allow: '0', deny: '2048' }],
    });
    world.discord.deleteChannel(STAFF_ROOM);
    await world.settle();
  };

  it('restores changed channels and rebuilds deleted ones after an administrator approves', async () => {
    const owner = world.as(OWNER);
    await owner.run('settings log-channel', { channel: STAFF_ROOM });
    await owner.run('snapshot create');
    await vandalize();

    const request = await world.as(MOD).run('recover', { snapshot: 1, 'recreate-missing': true });
    expect(request.text).toMatch(/restore name, topic, permissions[^]*\*\*#staff\*\*: create again/);
    expect((await request.press('Approve and restore')).text).toContain('You need **Administrator**');
    expect(world.discord.channels.get(GENERAL)?.name).toBe('hacked');

    const question = await request.press('Approve and restore', OWNER);
    expect((await question.press('Restore', OWNER)).text).toContain('1 channels restored, 1 created again');
    expect(world.discord.channels.get(GENERAL)).toMatchObject({
      name: 'general',
      topic: 'Talk',
      permission_overwrites: [],
    });
    const rebuilt = [...world.discord.channels.values()].find(({ name }) => name === 'staff')!;
    expect(rebuilt.permission_overwrites).toHaveLength(2);
    // The log channel setting follows the new channel.
    expect((await owner.run('settings view')).text).toContain(`default: <#${String(rebuilt.id)}>`);
    expect(
      world.discord.requests.some(
        ({ method, path }) => method === 'DELETE' && /^\/channels\/\d+$/.test(path),
      ),
    ).toBe(false);
  });

  it('leaves deleted channels alone unless asked', async () => {
    const owner = world.as(OWNER);
    await owner.run('snapshot create');
    await vandalize();
    const request = await owner.run('recover', { snapshot: 1 });
    expect(request.text).toContain('1 deleted channels stay deleted');
    await (await request.press('Approve and restore')).press('Restore');
    expect([...world.discord.channels.values()].map(({ name }) => name)).not.toContain('staff');
  });

  it('changes nothing when rejected, and cannot be approved afterwards', async () => {
    const owner = world.as(OWNER);
    await owner.run('snapshot create');
    await vandalize();
    const request = await owner.run('recover', { snapshot: 1 });
    const asPosted = structuredClone(request.post);
    expect((await request.press('Reject')).text).toContain('Nothing was changed');
    // Someone else may still have the old buttons on their screen.
    const late = await (await owner.use(asPosted, 'Approve and restore')).press('Restore');
    expect(late.text).toContain('decided already');
    expect(world.discord.channels.get(GENERAL)?.name).toBe('hacked');
  });

  it('expires after a day', async () => {
    const owner = world.as(OWNER);
    await owner.run('snapshot create');
    await vandalize();
    const request = await owner.run('recover', { snapshot: 1 });
    world.pass(25 * 3_600_000);
    expect((await (await request.press('Approve and restore')).press('Restore')).text).toContain(
      'over a day old',
    );
  });

  it('has nothing to do when nothing changed, and suggests snapshots', async () => {
    const owner = world.as(OWNER);
    await owner.run('snapshot create');
    expect((await owner.run('recover', { snapshot: 1 })).text).toContain('Nothing to restore');
    expect(await owner.suggestions('recover', 'snapshot', '1')).toEqual([
      expect.stringContaining('(manual)'),
    ]);
    expect((await owner.run('snapshot list')).text).toContain('#1');
  });
});

it('keeps emergency tools away from members', async () => {
  for (const command of ['lockdown status', 'snapshot list']) {
    for (const person of [ALICE, BOB])
      expect((await world.as(person).run(command)).text).toContain('You need');
  }
});
