import { describe, expect, it } from 'vitest';
import {
  ALICE,
  BOB,
  GENERAL,
  GUILD,
  LOUNGE,
  MOD,
  OWNER,
  STAFF_ROOM,
  snowflake,
} from '../support/fake-discord.js';
import { until, useWorld } from '../support/world.js';

const HOUR = 3_600_000;

describe('while the bot is running', () => {
  const world = useWorld();
  const chat = (person: string, count: number, channel = GENERAL) => {
    for (let index = 0; index < count; index++)
      world.discord.post(person, `message ${index}`, { channel_id: channel });
  };

  it('adds up a week of messages, edits, deletions and reactions into a profile', async () => {
    const { discord } = world;
    world.passUntil('12:00');
    const first = discord.post(ALICE, 'first');
    discord.post(ALICE, 'a reply', {
      message_reference: { message_id: first.id, channel_id: GENERAL, guild_id: GUILD },
    });
    await world.settle();
    discord.edit(first, 'first, corrected');
    discord.emit('MESSAGE_REACTION_ADD', {
      user_id: BOB,
      channel_id: GENERAL,
      message_id: first.id,
      guild_id: GUILD,
      member: discord.members.get(BOB)!,
      message_author_id: ALICE,
      emoji: { id: null, name: '👍' },
    });
    await world.settle();
    discord.delete(first.id);
    await world.settle();
    for (let day = 0; day < 2; day++) {
      world.passUntil('12:00');
      chat(ALICE, 1);
      await world.settle();
    }

    const week = await world.as(BOB).run('profile', { member: ALICE });
    expect(week.isPrivate).toBe(false);
    expect(week.text).toMatch(/alice: last 7 days/);
    expect(week.text).toMatch(/\*\*4\*\* sent\n1 replies\n0 attachments\n1 edits, 1 deleted/);
    expect(week.text).toMatch(/0 given\n1 received/);
    expect(week.text).toMatch(/\*\*3\*\* days now\n3 days at best/);

    const today = await week.pick('day');
    expect(today.text).toMatch(/alice: today[^]*\*\*1\*\* sent/);
    expect((await world.as(BOB).run('profile')).text).toMatch(/bob: last 7 days[^]*1 given/);
    expect((await world.as(BOB).menu('View activity', ALICE)).text).toContain('**4** sent');
  });

  it('keeps a streak until a day is missed', async () => {
    world.passUntil('12:00');
    for (let day = 0; day < 3; day++) {
      chat(ALICE, 1);
      await world.settle();
      world.pass(24 * HOUR);
    }
    const streak = async () => (await world.as(BOB).run('profile', { member: ALICE })).text;
    expect(await streak()).toMatch(/\*\*3\*\* days now/);
    world.pass(24 * HOUR);
    expect(await streak()).toMatch(/\*\*0\*\* days now\n3 days at best/);
  });

  it('counts calls, streams and games to the minute', async () => {
    const { discord } = world;
    world.passUntil('12:00');
    discord.voice(ALICE, LOUNGE);
    discord.presence(ALICE, 'online', ['Chess']);
    await world.settle();
    world.watch(30);
    discord.voice(ALICE, LOUNGE, { self_stream: true });
    await world.settle();
    world.watch(10);
    discord.voice(ALICE, null);
    discord.presence(ALICE, 'online');
    await world.settle();
    world.watch(20);
    discord.presence(ALICE, 'offline');
    await world.settle();

    const { text } = await world.as(ALICE).run('profile');
    expect(text).toContain('**40m** in calls\n10m streaming');
    expect(text).toContain('**1h** online');
    expect(text).toContain('Chess: **40m**');
    const { files } = await world.as(OWNER).run('export', { data: 'sessions' });
    const [header, ...rows] = files['sessions-week.csv']!.trim().split('\r\n');
    expect(header).toMatch(/kind/);
    expect(rows).toHaveLength(3);
    expect(rows.every((row) => row.includes('OBSERVED'))).toBe(true);
  });

  it('splits a call at midnight in the time zone of the server', async () => {
    await world.as(OWNER).run('settings timezone', { zone: 'Asia/Tokyo' });
    // Midnight in Tokyo is 15:00 UTC.
    world.passUntil('14:40');
    world.discord.voice(ALICE, LOUNGE);
    await world.settle();
    world.watch(60);
    world.discord.voice(ALICE, null);
    await world.settle();
    const days = await world.db.dailyUserStat.findMany({ where: { userId: ALICE }, orderBy: { day: 'asc' } });
    expect(days.map(({ voiceSeconds }) => voiceSeconds)).toEqual([20 * 60, 40 * 60]);
    expect((await world.as(ALICE).run('profile', { period: 'day' })).text).toContain('**40m** in calls');
  });

  it('ranks members, and lets anyone turn the page or change the period', async () => {
    world.passUntil('12:00');
    const crowd = Array.from({ length: 12 }, () => snowflake(Date.now() - 400 * 24 * HOUR));
    crowd.forEach((id) => world.discord.join(id));
    await world.settle();
    for (const [index, id] of crowd.entries()) chat(id, 13 - index);
    await world.settle();
    const board = await world.as(BOB).run('leaderboard', { by: 'messages' });
    expect(board.text).toMatch(new RegExp(`Messages: last 7 days\\n\\*\\*1\\.\\*\\* <@${crowd[0]}>: 13\\n`));
    expect(board.text).toContain('Page 1 of 2');
    const second = await board.press('Next', ALICE);
    expect(second.text).toContain(`**12.** <@${crowd[11]}>: 2`);

    world.pass(3 * 24 * HOUR);
    chat(BOB, 1);
    await world.settle();
    const today = await second.pick('day');
    expect(today.text).toMatch(new RegExp(`Messages: today\\n\\*\\*1\\.\\*\\* <@${BOB}>: 1\\n`));
    expect(today.text).not.toContain('**2.**');
  });

  it.each([
    ['voice', /Voice time: last 7 days\n\*\*1\.\*\* <@400000000000000002>: 8m\n/],
    ['games', /Game time: last 7 days\n\*\*1\.\*\* <@400000000000000002>: 8m\n/],
    ['online', /Online time: last 7 days\n\*\*1\.\*\* <@400000000000000002>: 8m\n/],
    ['streak', /Current streak\n\*\*1\.\*\* <@400000000000000002>: 1 day\n/],
    ['tenure', /Time in server\n\*\*1\.\*\* <@40000000000000000\d>: .*\n/],
  ])('ranks by %s', async (by, expected) => {
    world.passUntil('12:00');
    world.discord.voice(ALICE, LOUNGE);
    world.discord.presence(ALICE, 'online', ['Chess']);
    await world.settle();
    world.watch(8);
    await world.settle();
    expect((await world.as(BOB).run('leaderboard', { by })).text).toMatch(expected);
  });

  it('shows how the server is doing', async () => {
    world.passUntil('12:00');
    chat(ALICE, 3);
    chat(BOB, 2, STAFF_ROOM);
    const guest = snowflake(Date.now() - 400 * 24 * HOUR);
    world.discord.join(guest);
    await world.settle();
    world.pass(24 * HOUR);
    world.discord.leave(guest);
    chat(ALICE, 1);
    await world.settle();
    const { text } = await world.as(MOD).run('trends');
    expect(text).toContain('Messages: 6');
    expect(text).toContain('Active members: up to 2 per day');
    expect(text).toContain('1 joined, 1 left');
    expect(text).toContain(`<#${GENERAL}>: 4\n<#${STAFF_ROOM}>: 2`);
    expect((await world.as(MOD).run('trends', { period: 'all' })).text).toContain('One bar per month');
  });

  it('exports what was recorded, for administrators only', async () => {
    world.passUntil('12:00');
    world.discord.post(ALICE, '=1+1, "quoted"');
    await world.settle();
    expect((await world.as(MOD).run('export', { data: 'messages' })).text).toContain(
      'You need **Administrator**',
    );
    const owner = world.as(OWNER);
    const { files, isPrivate } = await owner.run('export', { data: 'messages', period: 'day' });
    expect(isPrivate).toBe(true);
    // A spreadsheet must not run message text as a formula.
    expect(files['messages-day.csv']).toContain(`"'=1+1, ""quoted"""`);
    await world.settle();
    for (const data of ['activity', 'channels', 'members', 'events']) {
      expect((await owner.run('export', { data })).text).toMatch(/\d+ rows/);
    }
    expect((await owner.run('export', { data: 'cases' })).text).toContain('There is no such data');
    await world.settle();
    expect(await world.db.eventLog.count({ where: { type: 'data.export', actorId: OWNER } })).toBe(5);
  });
});

describe('when the bot was away', () => {
  const world = useWorld({ start: false });

  it('does not claim to know when a running call started', async () => {
    world.discord.voice(ALICE, LOUNGE);
    await world.start();
    expect(await world.db.activitySession.findMany()).toMatchObject([
      { userId: ALICE, startObserved: false, endedAt: null },
    ]);
  });

  it('after a crash, closes sessions, records the gap and catches up on messages once', async () => {
    await world.start();
    world.passUntil('12:00');
    world.discord.voice(ALICE, LOUNGE);
    const seen = world.discord.post(ALICE, 'seen live');
    await world.settle();
    world.watch(4);
    await world.crash();
    world.pass(10 * 60_000);
    const missed = world.discord.post(BOB, 'sent while away', { quiet: true });
    world.pass(10 * 60_000);
    await world.start();
    await until(async () => {
      await world.settle();
      return (await world.db.message.count()) === 2;
    });

    const recovered = async (id: string) => (await world.db.message.findUnique({ where: { id } }))?.recovered;
    expect([await recovered(seen.id), await recovered(missed.id)]).toEqual([false, true]);
    const sessions = await world.db.activitySession.findMany({
      where: { kind: 'VOICE' },
      orderBy: { startedAt: 'asc' },
    });
    expect(sessions).toMatchObject([{ endReason: 'INTERRUPTED' }, { startObserved: false, endedAt: null }]);
    const { text } = await world.as(ALICE).run('profile');
    expect(text).toMatch(/\*\*1\*\* sent[^]*\*\*4m\*\* in calls/);
    expect((await world.as(ALICE).run('leaderboard', { by: 'messages' })).text).toContain(
      'except 20m while I was offline',
    );
  });

  it('loses nothing when the connection drops for a moment and resumes', async () => {
    world.discord.voice(ALICE, LOUNGE);
    await world.start();
    const resumed = new Promise((resolve) => world.ctx.client.once('shardResume', resolve));
    world.discord.disconnect({ resumable: true });
    await resumed;
    await world.settle();
    expect(await world.db.observationGap.count()).toBe(0);
    expect(world.ctx.sessions.openCount).toBe(1);
  });

  it('starts over when the connection cannot resume, and forgets who was online', async () => {
    const { discord } = world;
    discord.voice(ALICE, LOUNGE);
    discord.presence(BOB, 'online', ['Chess']);
    await world.start();
    expect(world.ctx.sessions.openCount).toBe(3);
    const lost = new Promise((resolve) => world.ctx.client.once('shardReconnecting', resolve));
    discord.disconnect({ resumable: false });
    await lost;
    // Both leave while nobody is watching.
    discord.voice(ALICE, null);
    discord.presence(BOB, 'offline');
    world.pass(60_000);
    await until(async () => (await world.db.observationGap.count()) === 1, 15_000);
    await world.settle();
    expect(world.ctx.sessions.openCount).toBe(0);
    const sessions = await world.db.activitySession.findMany();
    expect(sessions.map(({ endReason }) => endReason)).toEqual(['INTERRUPTED', 'INTERRUPTED', 'INTERRUPTED']);
  });
});
