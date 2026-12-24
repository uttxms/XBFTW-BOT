import { describe, expect, it } from 'vitest';
import {
  ALICE,
  BOB,
  BOT,
  GENERAL,
  LOGS,
  MOD,
  MOD_ROLE,
  OWNER,
  snowflake,
  type Post,
} from '../support/fake-discord.js';
import { textOf, useWorld } from '../support/world.js';

const world = useWorld();
const MINUTE = 60_000;
const DAY = 86_400_000;
const STRANGER = '400000000000000077';

const cases = () => world.db.moderationCase.findMany({ orderBy: { number: 'asc' } });
const timeoutOf = (id: string) =>
  world.discord.members.get(id)!.communication_disabled_until as string | null;

describe('warnings', () => {
  it('tells the member, numbers the case and shows it in the log channel', async () => {
    await world.as(OWNER).run('settings log-channel', { channel: LOGS });
    const reply = await world.as(MOD).run('warn', { member: ALICE, reason: 'Rude' });
    expect(reply.text).toMatch(/alice was warned[^]*Rude[^]*Case #1/);
    expect(reply.isPrivate).toBe(true);
    expect(world.discord.directMessages.map(({ userId }) => userId)).toEqual([ALICE]);
    expect(textOf(world.discord.directMessages[0]!.body)).toMatch(/You were warned in Home[^]*Rude/);
    await world.settle();
    expect(world.discord.messagesIn(LOGS).map(textOf).join('\n')).toContain('Rude');
  });

  it('still counts when the member does not accept direct messages', async () => {
    world.discord.closedDirectMessages.add(ALICE);
    const reply = await world.as(MOD).run('warn', { member: ALICE, reason: 'Rude' });
    expect(reply.text).toContain('I did not send them a direct message');
    expect(await cases()).toMatchObject([{ type: 'WARN', status: 'APPLIED' }]);
  });

  it('escalates at the limit, and leaves out warnings that are void or too old', async () => {
    await world
      .as(OWNER)
      .run('escalation set', { warnings: 2, action: 'timeout', duration: '1h', 'within-days': 30 });
    const mod = world.as(MOD);
    await mod.run('warn', { member: ALICE, reason: 'Long ago' });
    world.pass(31 * DAY);
    await mod.run('warn', { member: ALICE, reason: 'A mistake' });
    await mod.run('case void', { number: 2, reason: 'Wrong person' });
    expect((await mod.run('warn', { member: ALICE, reason: 'First that counts' })).text).not.toContain(
      'also',
    );
    expect(timeoutOf(ALICE)).toBeNull();

    const reply = await mod.run('warn', { member: ALICE, reason: 'Second that counts' });
    expect(reply.text).toContain('they were also **timed out** (case #5)');
    expect(Date.parse(timeoutOf(ALICE)!) - Date.now()).toBe(60 * MINUTE);
    expect((await cases()).at(-1)).toMatchObject({ type: 'TIMEOUT', source: 'ESCALATION', moderatorId: BOT });
  });

  it('explains an escalation that Discord refused, and keeps the warning', async () => {
    await world.as(OWNER).run('escalation set', { warnings: 1, action: 'kick' });
    world.discord.refuse('DELETE', /members/, 50_013);
    const reply = await world.as(MOD).run('warn', { member: ALICE, reason: 'Rude' });
    expect(reply.text).toContain('An escalation rule applied, but it failed');
    expect(await cases()).toMatchObject([
      { type: 'WARN', status: 'APPLIED' },
      { type: 'KICK', status: 'FAILED' },
    ]);
  });

  it('lists and removes escalation rules', async () => {
    const owner = world.as(OWNER);
    await owner.run('escalation set', { warnings: 3, action: 'ban' });
    expect((await owner.run('escalation list')).text).toContain('**3 warnings** in 30 days: ban');
    await owner.run('escalation remove', { warnings: 3 });
    expect((await owner.run('escalation list')).text).toContain('There are no rules yet');
    expect((await owner.run('escalation remove', { warnings: 3 })).text).toContain(
      'There is no rule for 3 warnings',
    );
  });
});

describe('timeouts, kicks and bans', () => {
  it('times a member out and releases them early', async () => {
    const mod = world.as(MOD);
    await mod.run('timeout', { member: ALICE, duration: '1h30m', reason: 'Calm down' });
    expect(Date.parse(timeoutOf(ALICE)!) - Date.now()).toBe(90 * MINUTE);
    await mod.run('untimeout', { member: ALICE, reason: 'Apologised' });
    expect(timeoutOf(ALICE)).toBeNull();
  });

  it.each([
    ['soon', 'Write a duration like'],
    ['29d', 'up to 28 days'],
  ])('refuses a timeout of "%s"', async (duration, message) => {
    const reply = await world.as(MOD).run('timeout', { member: ALICE, duration, reason: 'x' });
    expect(reply.text).toContain(message);
    expect(await cases()).toEqual([]);
  });

  it('kicks only after a confirmation', async () => {
    const mod = world.as(MOD);
    const question = await mod.run('kick', { member: ALICE, reason: 'Spam' });
    expect((await question.press('Cancel')).text).toContain('Nothing was changed');
    expect(world.discord.members.has(ALICE)).toBe(true);
    expect(await cases()).toEqual([]);

    const again = await mod.run('kick', { member: ALICE, reason: 'Spam' });
    expect((await again.press('Kick')).text).toContain('alice was kicked');
    expect(world.discord.members.has(ALICE)).toBe(false);
  });

  it('bans for a time, and lifts the ban when it ends', async () => {
    const question = await world
      .as(MOD)
      .run('ban', { user: ALICE, reason: 'Scam', duration: '7d', 'delete-messages': 3600 });
    expect(question.text).toMatch(/\*\*Length:\*\* 7d[^]*last 1h will be deleted/);
    await question.press('Ban');
    const request = world.discord.requests.find(
      ({ method, path }) => method === 'PUT' && path.includes('/bans/'),
    );
    expect(request?.body).toMatchObject({ delete_message_seconds: 3600 });

    world.pass(6 * DAY);
    await world.ctx.moderation.liftExpiredBans();
    expect(world.discord.bans.has(ALICE)).toBe(true);
    world.pass(DAY + MINUTE);
    await world.ctx.moderation.liftExpiredBans();
    await world.ctx.moderation.liftExpiredBans();
    expect(world.discord.bans.has(ALICE)).toBe(false);
    expect(await cases()).toMatchObject([{ type: 'BAN' }, { type: 'UNBAN', source: 'SYSTEM' }]);
  });

  it('does not end a ban that was made permanent later', async () => {
    const mod = world.as(MOD);
    await (await mod.run('ban', { user: ALICE, reason: 'Scam', duration: '1d' })).press('Ban');
    await (await mod.run('ban', { user: ALICE, reason: 'Did it again elsewhere' })).press('Ban');
    world.pass(2 * DAY);
    await world.ctx.moderation.liftExpiredBans();
    expect(world.discord.bans.has(ALICE)).toBe(true);
  });

  it('bans someone who is not in the server, and finds them again in the unban list', async () => {
    const mod = world.as(MOD);
    await (await mod.run('ban', { user: STRANGER, reason: 'Known raider' })).press('Ban');
    expect(world.discord.directMessages).toEqual([]);
    expect(await mod.suggestions('unban', 'user', 'user077')).toEqual(['user077 (no reason)']);
    expect((await mod.run('unban', { user: STRANGER, reason: 'Appeal' })).text).toContain(
      'user077 was unbanned',
    );
    expect((await mod.run('unban', { user: STRANGER, reason: 'Again' })).text).toContain(
      'That user is not banned',
    );
  });
});

describe('who may act on whom', () => {
  it('turns away members without the permission, whatever Discord let through', async () => {
    const reply = await world.as(BOB).run('warn', { member: ALICE, reason: 'x' });
    expect(reply.text).toContain('You need **Moderate Members**');
    expect(await cases()).toEqual([]);
  });

  it.each([
    ['the owner', OWNER, 'Nobody can do that to the server owner'],
    ['themselves', MOD, 'You cannot do that to yourself'],
    ['the bot', BOT, 'I cannot do that to myself'],
    ['someone who left', STRANGER, 'not in this server'],
  ])('does not let a moderator warn %s', async (_who, member, message) => {
    expect((await world.as(MOD).run('warn', { member, reason: 'x' })).text).toContain(message);
    expect(await cases()).toEqual([]);
  });

  it('protects members with an equal role', async () => {
    world.discord.updateMember(ALICE, { roles: [MOD_ROLE] });
    await world.settle();
    const reply = await world.as(MOD).run('timeout', { member: ALICE, duration: '1h', reason: 'x' });
    expect(reply.text).toContain('Your highest role must be above theirs');
  });

  it('records an action that Discord refuses as failed', async () => {
    world.discord.refuse('PATCH', /members/, 50_013);
    const reply = await world.as(MOD).run('timeout', { member: ALICE, duration: '1h', reason: 'x' });
    expect(reply.text).toContain('Discord says I am not allowed to do that');
    expect(await cases()).toMatchObject([{ status: 'FAILED' }]);
  });
});

describe('purge', () => {
  const contents = () => world.discord.messagesIn(GENERAL).map(({ content }) => content);

  it('deletes only what matches, and never pinned or old messages', async () => {
    const old = new Date(Date.now() - 15 * DAY).toISOString();
    world.discord.post(BOB, 'buy gold, long ago', { timestamp: old });
    world.discord.post(BOB, 'buy GOLD now');
    world.discord.post(BOB, 'hello');
    world.discord.post(ALICE, 'he said buy gold');
    world.discord.post(BOB, 'buy gold, pinned', { pinned: true });
    await world.settle();

    const question = await world
      .as(MOD)
      .run('purge', { count: 50, reason: 'Ads', from: BOB, contains: 'gold' });
    expect((await question.press('Delete')).text).toContain('Deleted 1 message');
    expect(contents()).toEqual(['buy gold, long ago', 'hello', 'he said buy gold', 'buy gold, pinned']);
    expect(await cases()).toMatchObject([{ type: 'PURGE', details: { requested: 50, deleted: 1 } }]);
    await world.settle();
    expect(await world.db.message.count({ where: { deletedAt: { not: null } } })).toBe(1);
  });

  it('stops at the number that was asked for, newest first', async () => {
    for (let index = 1; index <= 5; index++) world.discord.post(ALICE, `message ${index}`);
    await (await world.as(MOD).run('purge', { count: 2, reason: 'x' })).press('Delete');
    expect(contents()).toEqual(['message 1', 'message 2', 'message 3']);
  });
});

it('sets slowmode and turns it off', async () => {
  const mod = world.as(MOD);
  expect((await mod.run('slowmode', { duration: '10s' })).text).toContain('Slowmode set to 10s');
  expect(world.discord.channels.get(GENERAL)?.rate_limit_per_user).toBe(10);
  expect((await mod.run('slowmode', { duration: '7h' })).text).toContain('up to 6 hours');
  await mod.run('slowmode');
  expect(world.discord.channels.get(GENERAL)?.rate_limit_per_user).toBe(0);
  expect(await cases()).toMatchObject([
    { details: { toSeconds: 10 } },
    { details: { fromSeconds: 10, toSeconds: 0 } },
  ]);
});

describe('case history', () => {
  it('keeps what a reason said before it was edited', async () => {
    const mod = world.as(MOD);
    await mod.run('warn', { member: ALICE, reason: 'Rood' });
    await mod.run('case edit', { number: 1, reason: 'Rude' });
    const view = await mod.run('case view', { number: 1 });
    expect(view.text).toMatch(/warn for <@400000000000000002>[^]*Rude[^]*Edits[^]*Rood/);
    expect((await mod.run('case view', { number: 9 })).text).toContain('That did not work');
  });

  it('pages through the cases of one person', async () => {
    const mod = world.as(MOD);
    for (let number = 1; number <= 9; number++)
      await mod.run('note', { member: ALICE, reason: `Note ${number}` });
    await mod.run('note', { member: BOB, reason: 'Someone else' });
    const first = await mod.run('case list', { user: ALICE });
    expect(first.text).toContain('Note 9');
    expect(first.text).not.toMatch(/Note 1$|Someone else/m);
    const second = await first.press('Next');
    expect(second.text).toMatch(/Note 1$/m);
    expect(second.text).toContain('9 in total. Page 2 of 2');
    await expect(second.press('Next')).rejects.toThrow(/disabled/);
    expect(world.discord.directMessages).toEqual([]);
  });

  it('suggests cases by number', async () => {
    await world.as(MOD).run('warn', { member: ALICE, reason: 'Rude' });
    expect(await world.as(MOD).suggestions('case view', 'number', '1')).toEqual(['#1 warn: Rude']);
    expect(await world.as(BOB).suggestions('case view', 'number', '1')).toEqual([]);
  });

  it('records a ban made by hand once', async () => {
    const entry = {
      id: snowflake(),
      guild_id: '100000000000000001',
      action_type: 22,
      target_id: BOB,
      user_id: OWNER,
      reason: 'By hand',
    };
    world.discord.emit('GUILD_AUDIT_LOG_ENTRY_CREATE', entry);
    world.discord.emit('GUILD_AUDIT_LOG_ENTRY_CREATE', entry);
    await world.settle();
    expect(await cases()).toMatchObject([
      { type: 'BAN', source: 'EXTERNAL', reason: 'By hand', moderatorId: OWNER, targetId: BOB },
    ]);
  });
});

describe('right-click menus', () => {
  it('deletes a message and warns its author with one form', async () => {
    const message: Post = world.discord.post(ALICE, 'something rude');
    await world.settle();
    const menu = await world.as(MOD).menu('Delete and warn', message);
    const reply = await menu.fill({ reason: 'Language' });
    expect(reply.text).toMatch(/alice was warned[^]*Message\nDeleted/);
    expect(world.discord.messagesIn(GENERAL)).toEqual([]);
  });

  it('warns a member', async () => {
    const reply = await (await world.as(MOD).menu('Warn member', ALICE)).fill({ reason: 'Language' });
    expect(reply.text).toContain('alice was warned');
  });
});
