import { PermissionFlagsBits as P } from 'discord.js';
import { expect, it } from 'vitest';
import {
  BLUE_ROLE,
  BOB,
  GENERAL,
  GUILD,
  LOGS,
  LOUNGE,
  MOD,
  OWNER,
  RED_ROLE,
  STAFF_ROOM,
} from '../support/fake-discord.js';
import { textOf, useWorld } from '../support/world.js';

const world = useWorld();

/** Gives Bob a permission in the general channel only. */
async function allowBobInGeneral(permission: bigint): Promise<void> {
  world.discord.updateChannel(GENERAL, {
    permission_overwrites: [{ id: BOB, type: 1, allow: String(permission), deny: '0' }],
  });
  await world.settle();
}
const overwritesOf = (id: string) => JSON.stringify(world.discord.channels.get(id)!.permission_overwrites);

it('lets someone who manages one channel change only that channel', async () => {
  await allowBobInGeneral(P.ManageChannels);
  const bob = world.as(BOB);
  const before = [LOUNGE, STAFF_ROOM].map(overwritesOf);
  for (const channel of [LOUNGE, STAFF_ROOM]) {
    for (const command of ['lock', 'unlock']) {
      const { text } = await bob.run(command, { channel, reason: 'Mine now' });
      expect(text).toMatch(/You need .*\*\*Manage Channels\*\*/);
    }
    expect((await bob.run('slowmode', { channel, duration: '6h' })).text).toContain('**Manage Channels**');
  }
  expect([LOUNGE, STAFF_ROOM].map(overwritesOf)).toEqual(before);
  expect(await world.db.moderationCase.count()).toBe(0);

  expect((await bob.run('slowmode', { duration: '10s' })).text).toContain('Slowmode set to 10s');
  expect((await bob.run('lock', { reason: 'Argument' })).text).toContain('Channel locked');
});

it('needs a server-wide permission for role menus', async () => {
  await world.as(OWNER).run('rolemenu create', { title: 'Colours', style: 'buttons' });
  world.discord.updateMember(BOB, { roles: [BLUE_ROLE] });
  await allowBobInGeneral(P.ManageRoles);
  const bob = world.as(BOB);
  for (const [command, values] of [
    ['delete', { menu: 1 }],
    ['add', { menu: 1, role: RED_ROLE }],
    ['create', { title: 'Mine', style: 'buttons' }],
  ] as const) {
    expect((await bob.run(`rolemenu ${command}`, values)).text).toContain('You need **Manage Roles**');
  }
  expect(await bob.suggestions('rolemenu post', 'menu', '')).toEqual([]);
  expect(await world.db.roleMenu.count()).toBe(1);
  expect((await world.as(MOD).run('rolemenu list')).text).toContain('Colours');
});

it('lets only the bot owner decide where messages are quoted', async () => {
  const owner = world.as(OWNER);
  await owner.run('settings log-channel', { channel: LOGS });
  await owner.run('settings content', { 'show-in-log-channel': false });

  // Not even a server administrator may do this.
  const role = world.ctx.client.guilds.cache.get(GUILD)!.roles.cache.get(BLUE_ROLE)!;
  world.discord.roles.set(BLUE_ROLE, {
    ...world.discord.roles.get(BLUE_ROLE),
    permissions: String(P.Administrator | P.ManageGuild),
  });
  world.discord.emit('GUILD_ROLE_UPDATE', { guild_id: GUILD, role: world.discord.roles.get(BLUE_ROLE)! });
  world.discord.updateMember(BOB, { roles: [BLUE_ROLE] });
  await world.settle();
  expect(role.permissions.has('Administrator')).toBe(true);

  const attempts: Array<Record<string, string>> = [
    { channel: GENERAL },
    { channel: GENERAL, category: 'messages' },
    {},
  ];
  for (const person of [world.as(MOD), world.as(BOB)]) {
    for (const values of attempts) {
      expect((await person.run('settings log-channel', values)).text).toContain('Only the bot owner');
    }
    const quoting = await person.run('settings content', { 'show-in-log-channel': true });
    expect(quoting.text).toContain('Only the bot owner');
  }
  const { logging } = world.ctx.settings.get(GUILD);
  expect(logging).toMatchObject({ defaultChannelId: LOGS, channels: {}, showContentInChannel: false });

  await owner.run('settings content', { 'show-in-log-channel': true });
  const off = await world.as(MOD).run('settings content', { 'show-in-log-channel': false });
  expect(off.text).toContain('Quoted in the log channel: no');
  const secret = world.discord.post(OWNER, 'For staff only', { channel_id: STAFF_ROOM });
  await world.settle();
  world.discord.delete(secret.id);
  await world.settle();
  expect(world.discord.messagesIn(GENERAL).map(textOf).join()).not.toContain('For staff only');
});
