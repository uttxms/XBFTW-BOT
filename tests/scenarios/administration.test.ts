import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '../../src/core/logger.js';
import { InstanceLock } from '../../src/core/instance-lock.js';
import { TEST_DATABASE_URL } from '../support/database.js';
import { ALICE, BOB, GENERAL, LOGS, LOUNGE, MOD, OWNER, STAFF_ROOM } from '../support/fake-discord.js';
import { textOf, until, useWorld } from '../support/world.js';

const world = useWorld();
const DAY = 86_400_000;

describe('settings', () => {
  it('shows what was set, and records who changed it', async () => {
    const owner = world.as(OWNER);
    await owner.run('settings log-channel', { channel: LOGS });
    await owner.run('settings log-channel', { channel: STAFF_ROOM, category: 'moderation' });
    await owner.run('settings recording', { category: 'presence', enabled: false });
    await owner.run('settings content', { store: false, exclude: GENERAL });
    await owner.run('settings retention', { 'content-days': 30, 'event-days': 0 });
    await owner.run('settings timezone', { zone: 'Europe/Paris' });
    await owner.run('settings alerts', { channel: STAFF_ROOM });
    await owner.run('settings direct-messages', { enabled: false });
    const { text } = await owner.run('settings view');
    for (const line of [
      '🔴 presence',
      '🟢 messages',
      `default: <#${LOGS}>\nmoderation: <#${STAFF_ROOM}>`,
      'Not stored, kept 30 days',
      `Excluded: <#${GENERAL}>`,
      'Kept forever',
      'Europe/Paris',
      `Alerts: <#${STAFF_ROOM}>`,
      'Direct messages: off',
    ]) {
      expect(text).toContain(line);
    }
    await world.settle();
    expect(await world.db.eventLog.count({ where: { type: 'config.update', actorId: OWNER } })).toBe(8);
  });

  it('puts settings into effect at once', async () => {
    const owner = world.as(OWNER);
    await owner.run('settings direct-messages', { enabled: false });
    await owner.run('settings recording', { category: 'messages', enabled: false });
    await world.as(MOD).run('warn', { member: ALICE, reason: 'Rude' });
    world.discord.post(ALICE, 'hello');
    await world.settle();
    expect(world.discord.directMessages).toEqual([]);
    expect(await world.db.message.count()).toBe(0);

    await owner.run('settings recording', { category: 'messages', enabled: true });
    await owner.run('settings content', { store: false });
    world.discord.post(ALICE, 'hello again');
    await world.settle();
    expect(await world.db.message.findMany()).toMatchObject([{ content: null }]);
  });

  it('survives a restart', async () => {
    await world.as(OWNER).run('settings timezone', { zone: 'Europe/Paris' });
    await world.app.stop();
    await world.start();
    expect((await world.as(OWNER).run('settings view')).text).toContain('Europe/Paris');
  });

  it('suggests time zones and refuses others', async () => {
    const owner = world.as(OWNER);
    expect(await owner.suggestions('settings timezone', 'zone', 'new york')).toEqual(['America/New_York']);
    expect((await owner.run('settings timezone', { zone: 'Mars/Olympus' })).text).toContain(
      'Pick a time zone from the list',
    );
  });

  it.each(['settings content', 'settings retention'])(
    'asks for something to change in /%s',
    async (command) => {
      expect((await world.as(OWNER).run(command)).text).toContain('Give at least one option');
    },
  );
});

describe('stored data', () => {
  it('erases text and events when their time is up, and keeps the totals', async () => {
    await world.as(OWNER).run('settings retention', { 'content-days': 7, 'event-days': 30 });
    const post = world.discord.post(ALICE, 'old text');
    await world.settle();
    world.discord.edit(post, 'old text, edited');
    await world.settle();
    world.pass(8 * DAY);
    world.discord.post(ALICE, 'new text');
    await world.settle();
    await world.ctx.data.applyRetention();
    const contents = async () =>
      (await world.db.message.findMany({ orderBy: { createdAt: 'asc' } })).map(({ content }) => content);
    expect(await contents()).toEqual([null, 'new text']);
    expect(await world.db.messageRevision.count()).toBe(0);
    expect(await world.db.eventLog.count({ where: { type: 'message.edit' } })).toBe(1);

    world.pass(30 * DAY);
    await world.ctx.data.applyRetention();
    expect(await world.db.eventLog.count({ where: { type: 'message.edit' } })).toBe(0);
    expect((await world.as(ALICE).run('profile', { period: 'all' })).text).toContain('**2** sent');
  });

  it('deletes what is known about one member, except moderation cases', async () => {
    await world.as(MOD).run('warn', { member: ALICE, reason: 'Rude' });
    world.discord.voice(ALICE, LOUNGE);
    world.discord.post(ALICE, 'by alice');
    world.discord.post(BOB, 'by bob');
    await world.settle();
    const question = await world.as(OWNER).run('data delete-member', { user: ALICE });
    expect((await question.press('Delete')).text).toContain('records changed');
    world.watch(4);
    await world.settle();
    const { db } = world;
    expect(await db.message.findMany()).toMatchObject([{ authorId: BOB }]);
    expect(await db.dailyUserStat.findMany({ where: { userId: ALICE, messages: { gt: 0 } } })).toEqual([]);
    expect(await db.eventLog.count({ where: { userId: ALICE, category: { not: 'moderation' } } })).toBe(0);
    expect(await db.moderationCase.count({ where: { targetId: ALICE } })).toBe(1);
    expect(await db.eventLog.count({ where: { type: 'data.delete', actorId: OWNER } })).toBe(1);
  });

  it('deletes text from one channel only', async () => {
    world.discord.post(ALICE, 'general');
    world.discord.post(ALICE, 'staff', { channel_id: STAFF_ROOM });
    await world.settle();
    const owner = world.as(OWNER);
    await (await owner.run('data delete-content', { channel: STAFF_ROOM })).press('Cancel');
    expect(await world.db.message.count({ where: { content: null } })).toBe(0);
    await (await owner.run('data delete-content', { channel: STAFF_ROOM })).press('Delete');
    expect(await world.db.message.findMany({ orderBy: { id: 'asc' } })).toMatchObject([
      { content: 'general' },
      { content: null, contentState: 'EXPIRED' },
    ]);
  });

  it('posts a notice that matches the settings, and replaces the old one', async () => {
    const owner = world.as(OWNER);
    await owner.run('data post-notice', { channel: GENERAL });
    expect(textOf(world.discord.messagesIn(GENERAL)[0]!)).toMatch(/\*\*Presence\*\*: your status/);
    await owner.run('settings recording', { category: 'presence', enabled: false });
    await owner.run('data post-notice', { channel: GENERAL });
    const notices = world.discord.messagesIn(GENERAL);
    expect(notices).toHaveLength(1);
    expect(notices[0]!.pinned).toBe(true);
    expect(textOf(notices[0]!)).not.toContain('Presence');
  });
});

describe('help', () => {
  it('shows people only what they can use', async () => {
    const forBob = await world.as(BOB).run('help');
    expect(forBob.text).toContain('`/profile`');
    expect(forBob.text).not.toMatch(/`\/(ban|owner|settings)`/);
    expect((await world.as(MOD).run('help')).text).toContain('`/ban`');
    expect((await world.as(OWNER).run('help')).text).toContain('`/owner`');
  });

  it('opens a category, turns pages and explains one command', async () => {
    const mod = world.as(MOD);
    const category = await (await mod.run('help')).pick('moderation');
    expect(category.text).toMatch(/Page 1 of \d/);
    expect((await category.press('Next')).text).toMatch(/Page 2 of \d/);
    const one = await mod.run('help', { command: 'ban' });
    expect(one.text).toMatch(/\/ban <user> <reason>[^]*Needs \*\*Ban Members\*\*/);
    expect(await mod.suggestions('help', 'command', 'warn')).toContain('warn');
    expect((await world.as(BOB).run('help', { command: 'ban' })).text).toContain('no such command');
  });
});

describe('the bot owner', () => {
  it('gets reports that nobody else can open', async () => {
    const owner = world.as(OWNER);
    for (const report of ['health', 'servers', 'config', 'errors', 'usage']) {
      expect((await world.as(MOD).run(`owner ${report}`)).text).toContain('Only the bot owner');
    }
    expect((await owner.run('owner health')).text).toMatch(/Bot health[^]*0 lost since start/);
    expect((await owner.run('owner servers')).text).toMatch(
      /Home[^]*🟢 authorized[^]*Elsewhere[^]*🔴 ignored/,
    );
    expect((await owner.run('owner config')).text).toMatch(
      /Log channel: \*\*not set\*\*[^]*Missing permissions: none/,
    );
    await world.settle();
    expect((await owner.run('owner usage')).text).toMatch(/\/owner health: 2/);
  });

  it('finds errors that a command ran into, which the member only hears about', async () => {
    world.discord.refuse('PATCH', new RegExp(`^/channels/${GENERAL}$`), 40_000);
    const reply = await world.as(MOD).run('slowmode', { duration: '10s' });
    expect(reply.text).toContain('Something went wrong on my side');
    await world.settle();
    const { text } = await world.as(OWNER).run('owner errors');
    expect(text).toMatch(/\*\*1×\*\* `command:slowmode`/);
  });
});

describe("the bot's own status", () => {
  const shown = (state: string, ...activities: object[]) =>
    until(() => {
      const { botPresence } = world.discord;
      return (
        botPresence?.status === state && JSON.stringify(botPresence.activities) === JSON.stringify(activities)
      );
    });
  const watching = { type: 3, name: 'the server' };

  it('changes what was given and keeps the rest', async () => {
    const owner = world.as(OWNER);
    const reply = await owner.run('owner set-status', { text: 'Ask me with /help' });
    expect(reply.text).toContain('Ask me with /help');
    expect(reply.isPrivate).toBe(true);
    await shown('online', { type: 4, name: 'Custom Status', state: 'Ask me with /help' });

    await owner.run('owner set-status', { state: 'DND' });
    await shown('dnd', { type: 4, name: 'Custom Status', state: 'Ask me with /help' });

    const changed = await owner.run('owner set-status', { text: 'the server', activity: 'WATCHING' });
    expect(changed.text).toMatch(/Do Not Disturb\nWatching the server/);
    await shown('dnd', watching);

    expect((await owner.run('owner clear-status')).text).toContain('Online, no text');
    await shown('online');
  });

  it('is the same after a restart, and after a connection that could not resume', async () => {
    await world
      .as(OWNER)
      .run('owner set-status', { text: 'the server', activity: 'WATCHING', state: 'IDLE' });
    await world.app.stop();
    world.discord.botPresence = null;
    await world.start();
    await shown('idle', watching);

    const lost = new Promise((resolve) => world.ctx.client.once('shardReconnecting', resolve));
    world.discord.disconnect({ resumable: false });
    await lost;
    world.discord.botPresence = null;
    await shown('idle', watching);
  });

  it('is only for the bot owner, and needs something to show', async () => {
    const refused = await world.as(MOD).run('owner set-status', { text: 'hacked' });
    expect(refused.text).toContain('Only the bot owner');
    const owner = world.as(OWNER);
    expect((await owner.run('owner set-status')).text).toContain('Give at least one option');
    expect((await owner.run('owner set-status', { activity: 'PLAYING' })).text).toContain(
      'There is no status text yet',
    );
    expect(await world.db.botPresence.count()).toBe(0);
  });
});

describe('using commands', () => {
  it('asks people to slow down', async () => {
    const bob = world.as(BOB);
    await bob.run('help');
    expect((await bob.run('help', {}, { impatient: true })).text).toMatch(/Please wait [123] more second/);
    expect((await world.as(ALICE).run('help')).text).toContain('Commands you can use');
  });

  it('answers a button from an older version of the bot', async () => {
    const post = world.discord.post(ALICE, '', {
      components: [{ type: 1, components: [{ type: 2, style: 1, label: 'Old', custom_id: 'gone:1' }] }],
    });
    expect((await world.as(BOB).use(post, 'Old')).text).toContain('no longer in use');
  });
});

describe('weather', () => {
  const before = getGlobalDispatcher();
  let web: MockAgent;
  beforeEach(() => {
    web = new MockAgent();
    web.disableNetConnect();
    setGlobalDispatcher(web);
  });
  afterEach(async () => {
    setGlobalDispatcher(before);
    await web.close();
  });
  const paris = {
    name: 'Paris',
    admin1: 'Île-de-France',
    country: 'France',
    latitude: 48.85,
    longitude: 2.35,
  };
  const texas = {
    name: 'Paris',
    admin1: 'Texas',
    country: 'United States',
    latitude: 33.66,
    longitude: -95.55,
  };
  const find = (results?: object[]) =>
    web
      .get('https://geocoding-api.open-meteo.com')
      .intercept({ path: (path) => path.startsWith('/v1/search') })
      .reply(200, results ? { results } : {});

  it('reports the place that was picked from the suggestions', async () => {
    find([paris, texas]);
    let asked = '';
    web
      .get('https://api.open-meteo.com')
      .intercept({ path: (path) => Boolean((asked = path)) })
      .reply(200, {
        timezone: 'America/Chicago',
        current: {
          temperature_2m: 21.4,
          apparent_temperature: 20,
          relative_humidity_2m: 40,
          wind_speed_10m: 12,
          weather_code: 61,
        },
        daily: { temperature_2m_max: [25], temperature_2m_min: [14], precipitation_probability_max: [null] },
      });
    const bob = world.as(BOB);
    const places = await bob.suggestions('weather', 'place', 'paris');
    expect(places).toEqual(['Paris, Île-de-France, France', 'Paris, Texas, United States']);
    // Each address answers once here, so this also shows that the search was cached.
    const { text } = await bob.run('weather', { place: places[1]! });
    expect(text).toMatch(
      /Paris, Texas, United States\n\*\*21\.4°C\*\*, rain[^]*14°C to 25°C[^]*Rain\nunknown/,
    );
    expect(asked).toContain('latitude=33.66');
  });

  it('says so when it does not know the place, or the service is down', async () => {
    find();
    expect((await world.as(BOB).run('weather', { place: 'Atlantis' })).text).toContain(
      'I do not know a place called "Atlantis"',
    );
    web
      .get('https://geocoding-api.open-meteo.com')
      .intercept({ path: /search/ })
      .reply(503, '')
      .persist();
    expect((await world.as(BOB).run('weather', { place: 'Paris' })).text).toContain(
      'not answering right now',
    );
  });
});

it('lets only one bot process use the database', async () => {
  const logger = createLogger(world.ctx.env);
  const [first, second] = [0, 1].map(() => new InstanceLock(TEST_DATABASE_URL, logger, () => undefined));
  await first!.acquire();
  await expect(second!.acquire(0)).rejects.toThrow('Another bot process is using this database');
  await first!.release();
  await second!.acquire(0);
  await second!.release();
});
