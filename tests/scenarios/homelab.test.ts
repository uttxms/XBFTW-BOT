import { afterEach, beforeEach, expect, it } from 'vitest';
import { ALICE, BOB, GENERAL, GUILD, MOD, OWNER } from '../support/fake-discord.js';
import { ALICE_ON_JELLYFIN, FakeHomelab, STRANGER_ON_JELLYFIN } from '../support/fake-homelab.js';
import { textOf, useWorld } from '../support/world.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const world = useWorld({ start: false });
let homelab: FakeHomelab;

beforeEach(async () => {
  homelab = await FakeHomelab.start();
  await world.start(homelab.env);
});
afterEach(() => homelab.stop());

const film = (id: string, name: string, age: number, extra = {}) => ({
  Id: id,
  Name: name,
  Type: 'Movie',
  DateCreated: new Date(Date.now() - age).toISOString(),
  ...extra,
});
const episode = (id: string, number: number, age: number, extra = {}) =>
  film(id, `Part ${number}`, age, {
    Type: 'Episode',
    SeriesName: 'Some Show',
    ParentIndexNumber: 2,
    IndexNumber: number,
    ...extra,
  });

async function linkAlice(): Promise<void> {
  homelab.approvedBy = { Id: ALICE_ON_JELLYFIN, Name: 'alice-tv' };
  const code = await world.as(ALICE).run('jellyfin link');
  await code.press('I entered the code');
}

it('shows what is up, what is down, and only the groups that were chosen', async () => {
  homelab.services = [
    { group: 'Media', name: 'Jellyfin', up: true, uptime: 0.99999 },
    { group: 'Media', name: 'Requests', up: true, uptime: 1 },
    { group: 'Private', name: 'Passwords', up: false, uptime: 0.5 },
    { group: 'apps', name: 'New_app', up: null, uptime: -1 },
  ];
  const fine = await world.as(ALICE).run('status');
  expect(fine.isPrivate).toBe(false);
  expect(fine.text).toContain('No service is down');
  expect(fine.text).toContain('🟢 Jellyfin: 99.99%\n🟢 Requests: 100%');
  expect(fine.text).toContain('⚪ New\\_app: uptime unknown');
  expect(fine.text).not.toMatch(/Passwords|secret-host/);

  homelab.services[0]!.up = false;
  expect((await world.as(BOB).run('status')).text).toContain('No service is down');
  world.pass(2 * MINUTE);
  const down = await world.as(BOB).run('status', { uptime: '30d' });
  expect(down.text).toMatch(/1 of 3 services is down\n🔴 \*\*Jellyfin\*\*[^]*Uptime: last 30 days/);
});

it('says so when Gatus or Jellyfin does not answer', async () => {
  homelab.broken.add('gatus').add('jellyfin');
  expect((await world.as(ALICE).run('status')).text).toContain('Gatus is not answering right now');
  expect((await world.as(ALICE).run('nowplaying')).text).toContain('Jellyfin is not answering right now');
  // Nor does an outage break the background work.
  await world.app.checkIn();
  expect(await world.db.errorRecord.count()).toBe(0);
});

it('checks in with Gatus', async () => {
  await world.app.checkIn();
  expect(homelab.checkIns).toEqual(['xbftw-bot_bot']);
});

it('links an account only after its owner approved the code in Jellyfin', async () => {
  const start = await world.as(ALICE).run('jellyfin link');
  expect(start.isPrivate).toBe(true);
  expect(start.text).toContain('Your code: 123456');
  expect((await start.press('I entered the code')).text).toContain('has not seen the code yet');
  expect(await world.db.jellyfinLink.count()).toBe(0);

  homelab.approvedBy = { Id: ALICE_ON_JELLYFIN, Name: 'alice-tv' };
  const done = await start.press('I entered the code');
  expect(done.text).toContain('Linked to alice-tv');
  expect(done.isPrivate).toBe(true);
  // The bot does not stay signed in as the member.
  expect(homelab.openSessions).toBe(0);
  expect((await start.press('I entered the code')).text).toContain('no longer valid');

  // The same account linked by someone else moves over.
  const other = await world.as(BOB).run('jellyfin link');
  await other.press('I entered the code');
  expect(await world.db.jellyfinLink.findMany()).toMatchObject([{ userId: BOB }]);
});

it('explains when a code is too old, and when Quick Connect is off', async () => {
  homelab.approvedBy = { Id: ALICE_ON_JELLYFIN, Name: 'alice-tv' };
  const start = await world.as(ALICE).run('jellyfin link');
  world.pass(11 * MINUTE);
  expect((await start.press('I entered the code')).text).toContain('no longer valid');
  homelab.quickConnect = false;
  expect((await world.as(ALICE).run('jellyfin link')).text).toContain('Quick Connect is turned off');
  expect((await world.as(ALICE).run('jellyfin unlink')).text).toContain('No Jellyfin account is linked');
});

it('shows who watches what, and names only linked members', async () => {
  expect((await world.as(BOB).run('nowplaying')).text).toContain('Nobody is watching');
  await linkAlice();
  homelab.sessions = [
    {
      UserId: ALICE_ON_JELLYFIN,
      UserName: 'alice-tv',
      NowPlayingItem: { ...episode('e1', 3, 0), RunTimeTicks: 24_000_000_000 },
      PlayState: { PositionTicks: 6_000_000_000, IsPaused: true },
    },
    {
      UserId: STRANGER_ON_JELLYFIN,
      UserName: 'real name',
      NowPlayingItem: film('m1', 'A *Film*', 0, { ProductionYear: 1999 }),
    },
    { UserId: STRANGER_ON_JELLYFIN, UserName: 'idle' },
  ];
  const { text } = await world.as(BOB).run('nowplaying');
  expect(text).toContain(`⏸️ **Some Show** S2 E3 Part 3\n10m of 40m, <@${ALICE}>`);
  expect(text).toContain('▶️ **A \\*Film\\*** (1999)\n0s, someone who is not linked');
  expect(text).not.toContain('real name');
});

it('ranks watch time, shows it in profiles, and forgets it on request', async () => {
  world.passUntil('12:00');
  const play = (id: string, seconds: number, daysAgo: number, user = ALICE_ON_JELLYFIN) => ({
    id,
    user,
    title: `Film ${id}`,
    seconds,
    at: Date.now() - daysAgo * DAY,
  });
  homelab.plays = [
    play('1', 3600, 0),
    play('2', 1800, 3),
    play('3', 7200, 20),
    play('4', 9999, 0, STRANGER_ON_JELLYFIN),
    // More than one page.
    ...Array.from({ length: 250 }, (_, index) => play(`old${index}`, 60, 100 + index)),
  ];
  expect((await world.as(ALICE).run('profile')).text).not.toContain('Jellyfin');
  await linkAlice();
  expect(await world.db.jellyfinPlay.count()).toBe(253);

  const week = await world.as(BOB).run('leaderboard', { by: 'watching' });
  expect(week.text).toMatch(
    new RegExp(`Watch time on Jellyfin: last 7 days\\n\\*\\*1\\.\\*\\* <@${ALICE}>: 1h 30m`),
  );
  expect(week.text).toContain('From Jellystat');
  expect((await week.pick('month')).text).toContain(': 3h 30m');
  expect((await world.as(BOB).run('profile', { member: ALICE })).text).toContain('**1h 30m** watched');

  // Someone who continues watching makes the same entry longer. Only recent pages are read again.
  homelab.plays[0]!.seconds = 5400;
  homelab.historyRequests.length = 0;
  world.pass(MINUTE);
  await world.ctx.jellyfin.syncAll();
  expect(homelab.historyRequests).toEqual([1]);
  expect((await world.as(BOB).run('profile', { member: ALICE })).text).toContain('**2h** watched');

  expect((await world.as(ALICE).run('jellyfin unlink')).text).toContain('was deleted');
  expect(await world.db.jellyfinPlay.count()).toBe(0);
  await linkAlice();
  const question = await world.as(OWNER).run('data delete-member', { user: ALICE });
  expect((await question.press('Delete')).text).toContain('records changed');
  expect([await world.db.jellyfinPlay.count(), await world.db.jellyfinLink.count()]).toEqual([0, 0]);
});

it('announces new films and episodes once', async () => {
  homelab.library = [film('old', 'Old Film', DAY)];
  expect((await world.as(MOD).run('settings jellyfin-arrivals', { channel: GENERAL })).text).toContain(
    'will be announced',
  );
  const posts = () =>
    world.discord.requests.filter(
      ({ method, path }) => method === 'POST' && path.endsWith(`/${GENERAL}/messages`),
    );
  await world.ctx.jellyfin.announceArrivals();
  expect(posts()).toHaveLength(0);

  homelab.library.unshift(
    film('new', 'New [Film]', 10 * MINUTE, { ProductionYear: 2026, ProviderIds: { Imdb: 'tt0000001' } }),
    film('odd', 'Odd', 10 * MINUTE, { ProviderIds: { Imdb: 'tt1) [x](https://evil.test' } }),
    episode('e1', 1, 10 * MINUTE),
    episode('e2', 2, 10 * MINUTE),
    episode('later', 3, 10 * MINUTE, { LocationType: 'Virtual' }),
    film('scanning', 'Unfinished', MINUTE),
    film('shifted', 'Forgotten', 30 * DAY),
  );
  await world.ctx.jellyfin.announceArrivals();
  await world.ctx.jellyfin.announceArrivals();
  expect(posts()).toHaveLength(1);
  const text = textOf(posts()[0]!.body);
  expect(text).toContain('](https://www.imdb.com/title/tt0000001/)');
  expect(text).toContain('📺 **Some Show**: 2 episodes');
  expect(text).not.toMatch(/evil|Unfinished|Forgotten|Old Film/);

  await world.as(MOD).run('settings jellyfin-arrivals');
  homelab.library.unshift(film('unannounced', 'Quiet', 10 * MINUTE));
  await world.ctx.jellyfin.announceArrivals();
  expect(posts()).toHaveLength(1);
});

it('wraps up a year', async () => {
  world.passUntil('12:00');
  const year = new Date().getUTCFullYear();
  await linkAlice();
  await world.db.dailyUserStat.createMany({
    data: [
      { day: `${year}-03-01`, messages: 40, voiceSeconds: 3600 },
      { day: `${year}-03-02`, messages: 7, voiceSeconds: 0 },
      { day: `${year - 1}-12-31`, messages: 900, voiceSeconds: 0 },
    ].map((row) => ({ ...row, day: new Date(row.day), guildId: GUILD, userId: ALICE })),
  });
  await world.db.dailyGameStat.create({
    data: { guildId: GUILD, userId: ALICE, game: 'Chess', day: new Date(`${year}-03-01`), seconds: 7200 },
  });
  homelab.plays = [1, 2].map((id) => ({
    id: String(id),
    user: ALICE_ON_JELLYFIN,
    title: `Part ${id}`,
    series: 'Some Show',
    seconds: 1800,
    at: Date.parse(`${year}-04-0${id}T12:00:00Z`),
  }));
  await linkAlice();

  const { text } = await world.as(BOB).run('wrapped', { member: ALICE, year });
  expect(text).toContain(`alice: ${year} wrapped`);
  expect(text).toMatch(/\*\*47\*\* sent[^]*\*\*1h\*\* in calls[^]*on \*\*2\*\* days/);
  expect(text).toContain(`**40** on ${year}-03-01`);
  expect(text).toContain('1. Chess: **2h**');
  expect(text).toContain('Watched on Jellyfin: 1h\n1. Some Show: **1h**');
  expect((await world.as(BOB).run('wrapped', { year: 2020 })).text).toContain('Nothing was recorded in 2020');
  expect((await world.as(BOB).run('wrapped')).text).toMatch(/bob: \d{4} wrapped/);
});

it('keeps watch history out of servers that the person is not in', async () => {
  const year = new Date().getUTCFullYear();
  homelab.plays = [
    {
      id: '1',
      user: ALICE_ON_JELLYFIN,
      title: 'Some Film',

      seconds: 1800,
      at: Date.now() - MINUTE,
    },
  ];
  await linkAlice();
  const bob = world.as(BOB);
  expect((await bob.run('wrapped', { member: ALICE, year })).text).toContain('Some Film');
  expect((await bob.run('profile', { member: ALICE, period: 'all' })).text).toContain('watched');

  world.discord.leave(ALICE);
  await world.settle();
  expect((await bob.run('wrapped', { member: ALICE, year })).text).not.toMatch(/Some Film|Jellyfin/);
  expect((await bob.run('profile', { member: ALICE, period: 'all' })).text).not.toContain('Jellyfin');
});
