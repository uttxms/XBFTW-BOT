import { describe, expect, it } from 'vitest';
import { ALICE, BOB, GENERAL, LOGS, MOD, OWNER, RED_ROLE, snowflake, user } from '../support/fake-discord.js';
import { textOf, until, useWorld } from '../support/world.js';

const world = useWorld();
const DAY = 86_400_000;
const said = () => world.discord.messagesIn(GENERAL).map(({ content }) => content);
const alerts = () =>
  world.discord.messagesIn(LOGS).filter((post) => /raid|Suspicious|could not act/i.test(textOf(post)));

describe('spam', () => {
  it('removes a flood and times the sender out, but leaves others alone', async () => {
    await world
      .as(OWNER)
      .run('automod spam', { enabled: true, 'max-messages': 4, window: 5, action: 'timeout', timeout: 15 });
    world.discord.post(BOB, 'normal message');
    for (let index = 0; index < 5; index++) world.discord.post(ALICE, `spam ${index}`);
    await until(() => world.db.moderationCase.findFirst({ where: { status: 'APPLIED' } }));
    await world.settle();
    expect(said()).toEqual(['normal message']);
    expect(await world.db.moderationCase.findMany()).toMatchObject([
      { type: 'TIMEOUT', source: 'AUTOMOD', targetId: ALICE },
    ]);
    expect(
      Date.parse(world.discord.members.get(ALICE)!.communication_disabled_until as string) - Date.now(),
    ).toBe(15 * 60_000);
  });

  it('only deletes when it is set to delete', async () => {
    await world.as(OWNER).run('automod spam', { enabled: true, action: 'delete', 'block-invites': true });
    world.discord.post(ALICE, 'join discord.gg/abcdef');
    world.discord.post(ALICE, 'hello');
    await until(() => said().length === 1);
    await world.settle();
    expect(said()).toEqual(['hello']);
    expect(await world.db.moderationCase.count()).toBe(0);
  });

  it('exempts roles, channels and moderators', async () => {
    const owner = world.as(OWNER);
    await owner.run('automod spam', { enabled: true, 'max-messages': 3 });
    await owner.run('automod exempt', { role: RED_ROLE });
    world.discord.updateMember(ALICE, { roles: [RED_ROLE] });
    await world.settle();
    for (const sender of [ALICE, MOD])
      for (let index = 0; index < 5; index++) world.discord.post(sender, `m${index}`);
    await world.settle();
    expect(said()).toHaveLength(10);

    expect((await owner.run('automod exempt', { channel: GENERAL })).text).toContain(`<#${GENERAL}>`);
    for (let index = 0; index < 5; index++) world.discord.post(BOB, `m${index}`);
    await world.settle();
    expect(said()).toHaveLength(15);
  });

  it('raises an alert when it cannot act on the sender', async () => {
    const owner = world.as(OWNER);
    await owner.run('settings alerts', { channel: LOGS });
    await owner.run('automod spam', { enabled: true, 'max-messages': 3, action: 'timeout' });
    world.discord.roles.set(RED_ROLE, { ...world.discord.roles.get(RED_ROLE), position: 50 });
    world.discord.emit('GUILD_ROLE_UPDATE', {
      guild_id: '100000000000000001',
      role: world.discord.roles.get(RED_ROLE)!,
    });
    world.discord.updateMember(ALICE, { roles: [RED_ROLE] });
    await world.settle();
    for (let index = 0; index < 4; index++) world.discord.post(ALICE, `spam ${index}`);
    await until(() => alerts().length > 0);
    expect(textOf(alerts()[0]!)).toContain('My highest role must be above theirs');
  });
});

describe('joins', () => {
  const newcomers = (count: number) => Array.from({ length: count }, () => snowflake(Date.now() - 400 * DAY));

  it('warns about a raid once, removes nobody, and offers a lockdown to administrators', async () => {
    const owner = world.as(OWNER);
    await owner.run('settings alerts', { channel: LOGS });
    await owner.run('automod raid', { joins: 5, window: 30 });
    const raiders = newcomers(7);
    raiders.forEach((id) => world.discord.join(id));
    await until(() => alerts().length > 0);
    await world.settle();
    expect(alerts()).toHaveLength(1);
    expect(textOf(alerts()[0]!)).toMatch(/Possible raid[^]*Nobody was removed/);
    expect(raiders.every((id) => world.discord.members.has(id))).toBe(true);

    const [alert] = alerts();
    expect((await world.as(MOD).use(alert!, 'Lock down the server')).text).toContain(
      'You need **Administrator**',
    );
    const question = await owner.use(alert!, 'Lock down the server');
    expect((await question.press('Lock down')).text).toContain('The server is locked down');
  });

  it('does not mistake a slow trickle for a raid', async () => {
    const owner = world.as(OWNER);
    await owner.run('settings alerts', { channel: LOGS });
    await owner.run('automod raid', { joins: 3, window: 30 });
    for (const id of newcomers(6)) {
      world.discord.join(id);
      await world.settle();
      world.pass(20_000);
    }
    expect(alerts()).toEqual([]);
  });

  it('points out a new account, and acts from the alert with a reason', async () => {
    await world.as(OWNER).run('settings alerts', { channel: LOGS });
    const suspect = snowflake(Date.now() - DAY);
    world.discord.join(suspect);
    await until(() => alerts().length > 0);
    const [alert] = alerts();
    expect(textOf(alert!)).toContain(user(suspect).username);

    const form = await world.as(MOD).use(alert!, 'Timeout');
    expect((await form.fill({ reason: 'Checking', duration: 'whenever' })).text).toContain(
      'Write a duration like',
    );
    expect((await form.fill({ reason: 'Checking', duration: '2h' })).text).toContain('was timed out');
    expect((await world.as(BOB).use(alert!, 'Ban')).text).toContain('You need **Moderate Members**');
  });

  it('points out someone who comes back with a history', async () => {
    const owner = world.as(OWNER);
    await owner.run('settings alerts', { channel: LOGS });
    const returning = snowflake(Date.now() - 400 * DAY);
    world.discord.join(returning);
    await world.settle();
    expect(alerts()).toEqual([]);
    await (await owner.run('kick', { member: returning, reason: 'Ads' })).press('Kick');
    world.pass(60_000);
    world.discord.join(returning);
    await until(() => alerts().length > 0);
    expect(textOf(alerts()[0]!)).toMatch(/1 .*case/);
  });
});

it('shows the rules that are in force', async () => {
  const owner = world.as(OWNER);
  await owner.run('automod spam', { enabled: true, action: 'kick', 'max-messages': 9 });
  await owner.run('automod suspicious-joins', { enabled: false });
  const { text } = await owner.run('automod status');
  expect(text).toMatch(
    /Anti-spam: on\n9 messages in 6s[^]*\*\*kick\*\*[^]*Raid alerts: on[^]*Suspicious joins: off/,
  );
  expect((await owner.run('automod spam')).text).toContain('Give at least one option');
});
