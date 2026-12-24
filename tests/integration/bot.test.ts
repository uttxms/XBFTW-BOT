import { PermissionFlagsBits as P } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../../src/app.js';
import type { Database } from '../../src/core/database.js';
import { emptyDatabase, TEST_DATABASE_URL } from '../support/database.js';
import {
  ALICE,
  BOB,
  FakeDiscord,
  GUILD_ID,
  HIDDEN_ID,
  OTHER_GUILD_ID,
  OWNER_ID,
  SECRET_ID,
  snowflake,
  TEXT_ID,
  user,
  VOICE_ID,
} from '../support/fake-discord.js';
import { settle, startApp, until } from '../support/harness.js';

const ADMIN = P.Administrator | P.ManageGuild | P.ModerateMembers | P.BanMembers | P.KickMembers;

const voiceState = (userId: string, channelId: string | null, extra = {}) => ({
  guild_id: GUILD_ID,
  user_id: userId,
  channel_id: channelId,
  session_id: 'voice',
  deaf: false,
  mute: false,
  self_deaf: false,
  self_mute: false,
  self_video: false,
  suppress: false,
  request_to_speak_timestamp: null,
  ...extra,
});
const presence = (userId: string, status: string, games: string[] = []) => ({
  guild_id: GUILD_ID,
  user: { id: userId },
  status,
  client_status: status === 'offline' ? {} : { desktop: status },
  activities: games.map((name) => ({ id: name, name, type: 0, created_at: Date.now() })),
});
const userOption = (id: string, name = 'member') => ({ name, type: 6, value: id });
const textOption = (name: string, value: string) => ({ name, type: 3, value });
const resolvedUser = (discord: FakeDiscord, id: string) => ({
  users: { [id]: user(id) },
  members: { [id]: { ...discord.members.get(id), user: undefined, permissions: '0' } },
});

describe.skipIf(!TEST_DATABASE_URL)('the bot, connected to a fake Discord', () => {
  let db: Database;
  let discord: FakeDiscord;
  let app: App;

  beforeEach(async () => {
    db = await emptyDatabase();
    discord = new FakeDiscord();
  });
  afterEach(async () => {
    await app.stop();
    await discord.close();
    await db.$disconnect();
  });

  const warn = (target: string, permissions = ADMIN) =>
    discord.command(
      OWNER_ID,
      permissions,
      'warn',
      [userOption(target), textOption('reason', 'Rude')],
      resolvedUser(discord, target),
    );

  describe('messages', () => {
    it('stores a message, its edit and its deletion, and counts each once', async () => {
      app = await startApp(db, discord);
      const message = discord.message(ALICE, 'first version\u0000');
      discord.send('MESSAGE_CREATE', message);
      discord.send('MESSAGE_CREATE', message);
      const edited = { ...message, content: 'second version', edited_timestamp: new Date().toISOString() };
      discord.send('MESSAGE_UPDATE', edited);
      discord.send('MESSAGE_UPDATE', edited);
      discord.send('MESSAGE_DELETE', { id: message.id, channel_id: TEXT_ID, guild_id: GUILD_ID });
      await settle(app);

      expect(await db.message.findMany()).toMatchObject([
        { content: 'second version', contentState: 'STORED', deletedAt: expect.any(Date) as Date },
      ]);
      expect(await db.messageRevision.findMany()).toMatchObject([{ previous: 'first version' }]);
      expect(await db.dailyUserStat.findMany()).toMatchObject([
        { userId: ALICE, messages: 1, edits: 1, deletions: 1 },
      ]);
      const events = await db.eventLog.findMany({ where: { category: 'messages' } });
      expect(events.map(({ type }) => type).sort()).toEqual(['message.delete', 'message.edit']);
      expect(JSON.stringify(events.map(({ data }) => data))).not.toContain('version');
    });

    it('ignores servers that are not authorized', async () => {
      app = await startApp(db, discord);
      discord.send('MESSAGE_CREATE', {
        ...discord.message(ALICE, 'elsewhere'),
        guild_id: OTHER_GUILD_ID,
        channel_id: '200000000000000099',
      });
      await settle(app);
      expect(await db.message.count()).toBe(0);
      expect(await db.member.count({ where: { guildId: OTHER_GUILD_ID } })).toBe(0);
      expect(await db.guild.count()).toBe(1);
    });

    it('keeps text out of excluded channels, and everything of members who opted out', async () => {
      app = await startApp(db, discord);
      await app.ctx.settings.update(GUILD_ID, OWNER_ID, 'test', ({ logging }) => {
        logging.contentExclusions = [SECRET_ID];
      });
      await app.ctx.policy.setOptOut(GUILD_ID, BOB, true);
      discord.send('MESSAGE_CREATE', discord.message(ALICE, 'hush', { channel_id: SECRET_ID }));
      discord.send('MESSAGE_CREATE', discord.message(BOB, 'not me'));
      await settle(app);
      expect(await db.message.findMany()).toMatchObject([
        { authorId: ALICE, content: null, contentState: 'EXCLUDED' },
      ]);
      expect(await db.dailyUserStat.count({ where: { userId: BOB } })).toBe(0);
    });

    it('stops recording a category that was turned off', async () => {
      app = await startApp(db, discord);
      await app.ctx.settings.update(GUILD_ID, OWNER_ID, 'test', ({ logging }) => {
        logging.disabledCategories = ['messages'];
      });
      discord.send('MESSAGE_CREATE', discord.message(ALICE, 'hello'));
      await settle(app);
      expect(await db.message.count()).toBe(0);
      expect(await db.eventLog.findFirst({ where: { type: 'config.update' } })).toMatchObject({
        actorId: OWNER_ID,
      });
    });
  });

  describe('sessions and gaps', () => {
    it('marks a call that was already running, and records a new one from its start', async () => {
      discord.voiceStates = [voiceState(ALICE, VOICE_ID)];
      app = await startApp(db, discord);
      discord.send('VOICE_STATE_UPDATE', voiceState(BOB, VOICE_ID));
      discord.send('VOICE_STATE_UPDATE', voiceState(BOB, VOICE_ID, { self_stream: true }));
      discord.send('PRESENCE_UPDATE', presence(BOB, 'online', ['Chess']));
      await new Promise((resolve) => setTimeout(resolve, 1_100));
      discord.send('VOICE_STATE_UPDATE', voiceState(BOB, null));
      discord.send('PRESENCE_UPDATE', presence(BOB, 'offline'));
      await settle(app);

      const sessions = await db.activitySession.findMany({ orderBy: { startedAt: 'asc' } });
      const of = (userId: string, kind: string) =>
        sessions.find((session) => session.userId === userId && session.kind === kind);
      expect(of(ALICE, 'VOICE')).toMatchObject({ startObserved: false, endedAt: null });
      expect(of(BOB, 'VOICE')).toMatchObject({
        startObserved: true,
        endReason: 'OBSERVED',
        streamSeconds: 1,
      });
      expect(of(BOB, 'GAME')).toMatchObject({ subject: 'Chess', endReason: 'OBSERVED' });
      expect(await db.dailyGameStat.findMany()).toMatchObject([{ userId: BOB, game: 'Chess', seconds: 1 }]);
      const types = await db.eventLog.findMany({ where: { userId: BOB }, select: { type: true } });
      expect(types.map(({ type }) => type)).toEqual(
        expect.arrayContaining([
          'voice.join',
          'voice.state',
          'voice.leave',
          'presence.status',
          'presence.activity',
        ]),
      );
    });

    it('recovers after a restart: closes sessions, records the gap, and fetches missed messages once', async () => {
      discord.voiceStates = [voiceState(ALICE, VOICE_ID)];
      app = await startApp(db, discord);
      const seen = discord.message(ALICE, 'seen live');
      discord.send('MESSAGE_CREATE', seen);
      await settle(app);
      // The process is killed: nothing is closed, and the last sign of life is ten minutes old.
      const lastBeat = new Date(Date.now() - 600_000);
      await app.ctx.client.destroy();
      await db.heartbeat.upsert({
        where: { id: 1 },
        create: { id: 1, beatAt: lastBeat },
        update: { beatAt: lastBeat },
      });

      const missed = discord.message(BOB, 'sent while away');
      discord.history.set(TEXT_ID, [missed, seen]);
      discord.channels.get(TEXT_ID)!.last_message_id = missed.id;
      app = await startApp(db, discord);
      await until(async () => (await db.observationGap.count()) === 1);
      await until(async () => {
        await settle(app);
        return (await db.message.count()) === 2;
      });

      expect(await db.message.findUnique({ where: { id: missed.id as string } })).toMatchObject({
        recovered: true,
      });
      expect(await db.message.findUnique({ where: { id: seen.id as string } })).toMatchObject({
        recovered: false,
      });
      const stats = await db.dailyUserStat.findMany({ where: { messages: { gt: 0 } } });
      expect(stats.map(({ messages }) => messages)).toEqual([1, 1]);
      const sessions = await db.activitySession.findMany({
        where: { kind: 'VOICE' },
        orderBy: { startedAt: 'asc' },
      });
      expect(sessions).toMatchObject([{ endReason: 'INTERRUPTED' }, { startObserved: false, endedAt: null }]);
      expect((await db.observationGap.findFirst())?.cause).toBe('offline');
      expect((await app.ctx.stats.coverage(GUILD_ID, 'day')).missedSeconds).toBeGreaterThan(0);
    });

    it('sees no gap when the connection resumes', async () => {
      discord.voiceStates = [voiceState(ALICE, VOICE_ID)];
      app = await startApp(db, discord);
      const resumed = new Promise((resolve) => app.ctx.client.once('shardResume', resolve));
      discord.disconnect(true);
      await resumed;
      await settle(app);
      expect(await db.observationGap.count()).toBe(0);
      expect(app.ctx.sessions.openCount).toBe(1);
      expect(app.ctx.sessions.isPaused).toBe(false);
    });

    it('starts over when the connection cannot resume, and forgets who was online', async () => {
      discord.voiceStates = [voiceState(ALICE, VOICE_ID)];
      discord.presences = [presence(BOB, 'online', ['Chess'])];
      app = await startApp(db, discord);
      expect(app.ctx.sessions.openCount).toBe(3);
      await new Promise((resolve) => setTimeout(resolve, 1_100));
      // Both leave while the bot is disconnected.
      discord.voiceStates = [];
      discord.presences = [];
      discord.disconnect(false);
      await until(async () => (await db.observationGap.count()) === 1, 15_000);
      await settle(app);
      expect(app.ctx.sessions.openCount).toBe(0);
      const sessions = await db.activitySession.findMany();
      expect(sessions.map(({ endReason }) => endReason)).toEqual(Array(3).fill('INTERRUPTED'));
    }, 30_000);
  });

  describe('commands', () => {
    it('warns, records a case, and escalates at the limit', async () => {
      app = await startApp(db, discord);
      await app.ctx.settings.update(GUILD_ID, OWNER_ID, 'test', ({ moderation }) => {
        moderation.escalation = [{ warnings: 2, withinDays: 30, action: 'timeout', minutes: 60 }];
      });
      const first = warn(ALICE);
      await until(() => discord.replies(first).length > 0);
      // The command has a cooldown.
      await new Promise((resolve) => setTimeout(resolve, 3_100));
      const second = warn(ALICE);
      const reply = await until(() => discord.replies(second)[0]);

      expect(String(reply.description)).toMatch(/also \*\*timed out\*\* \(case #3\)/);
      expect(await db.moderationCase.findMany({ orderBy: { number: 'asc' } })).toMatchObject([
        { number: 1, type: 'WARN', status: 'APPLIED', source: 'COMMAND', moderatorId: OWNER_ID },
        { number: 2, type: 'WARN' },
        { number: 3, type: 'TIMEOUT', source: 'ESCALATION' },
      ]);
      const patch = discord.calls.find(
        ({ method, path }) => method === 'PATCH' && path.endsWith(`/members/${ALICE}`),
      );
      expect(patch?.body.communication_disabled_until).toBeTruthy();
      await settle(app);
      expect(await db.eventLog.count({ where: { type: 'command.use' } })).toBe(2);
    });

    it('refuses callers without permission, even if Discord let the command through', async () => {
      app = await startApp(db, discord);
      const id = discord.command(
        BOB,
        P.SendMessages,
        'warn',
        [userOption(ALICE), textOption('reason', 'x')],
        resolvedUser(discord, ALICE),
      );
      const reply = await until(() => discord.replies(id)[0]);
      expect(reply.description).toMatch(/You need \*\*Moderate Members\*\*/);
      const owner = discord.command(ALICE, ADMIN, 'owner', [{ name: 'health', type: 1, options: [] }]);
      expect((await until(() => discord.replies(owner)[0])).description).toMatch(/Only the bot owner/);
      expect(await db.moderationCase.count()).toBe(0);
    });

    it('will not act on the server owner', async () => {
      app = await startApp(db, discord);
      const id = warn(OWNER_ID);
      expect((await until(() => discord.replies(id)[0])).title).toBe('That did not work');
      expect(await db.moderationCase.count()).toBe(0);
    });

    it.each([
      ['help', []],
      ['profile', []],
      ['leaderboard', [textOption('by', 'messages')]],
      ['leaderboard', [textOption('by', 'streak')]],
      ['leaderboard', [textOption('by', 'tenure')]],
      ['trends', []],
      ['trends', [textOption('period', 'all')]],
      ['logs', [{ name: 'search', type: 1, options: [] }]],
      ['settings', [{ name: 'view', type: 1, options: [] }]],
      ['automod', [{ name: 'status', type: 1, options: [] }]],
      ['privacy', [{ name: 'info', type: 1, options: [] }]],
      ['onboarding', [{ name: 'status', type: 1, options: [] }]],
      ['owner', [{ name: 'health', type: 1, options: [] }]],
      ['owner', [{ name: 'servers', type: 1, options: [] }]],
      ['owner', [{ name: 'config', type: 1, options: [] }]],
      ['owner', [{ name: 'errors', type: 1, options: [] }]],
      ['owner', [{ name: 'usage', type: 1, options: [] }]],
      ['case', [{ name: 'list', type: 1, options: [] }]],
      ['snapshot', [{ name: 'create', type: 1, options: [] }]],
      ['export', [textOption('data', 'members')]],
    ])('answers /%s %j', async (name, options) => {
      app = await startApp(db, discord);
      discord.send('MESSAGE_CREATE', discord.message(OWNER_ID, 'hello'));
      await settle(app);
      const id = discord.command(OWNER_ID, ADMIN, name, options);
      const reply = await until(() => discord.replies(id)[0]);
      expect(reply.title).not.toBe('That did not work');
    });
  });

  describe('protection', () => {
    it('locks every visible channel and restores the exact permissions', async () => {
      app = await startApp(db, discord);
      const guild = app.ctx.client.guilds.cache.get(GUILD_ID)!;
      const owner = await guild.members.fetch(OWNER_ID);
      const before = structuredClone(
        [...discord.channels.values()].map((c) => [c.id, c.permission_overwrites]),
      );

      const start = await app.ctx.locks.startLockdown(guild, owner, 'Raid');
      expect(start).toMatchObject({ changed: 3, failed: [] });
      expect(discord.calls.some(({ path }) => path === `/channels/${HIDDEN_ID}`)).toBe(false);
      const everyone = (
        discord.channels.get(TEXT_ID)!.permission_overwrites as Array<{ id: string; deny: string }>
      ).find(({ id }) => id === GUILD_ID);
      expect(BigInt(everyone!.deny) & P.SendMessages).toBe(P.SendMessages);
      await expect(app.ctx.locks.startLockdown(guild, owner, 'Again')).rejects.toThrow(/already/);

      // A snapshot made during the lockdown holds the normal permissions.
      const snapshot = await app.ctx.snapshots.take(guild, 'MANUAL', OWNER_ID);
      expect(snapshot?.hiddenChannels).toBe(1);
      const saved = await app.ctx.snapshots.read(GUILD_ID, snapshot!.id);
      expect(saved.channels.find(({ id }) => id === TEXT_ID)?.overwrites).toEqual([]);

      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(await app.ctx.locks.endLockdown(guild, owner, 'Over')).toMatchObject({ changed: 3, failed: [] });
      expect([...discord.channels.values()].map((c) => [c.id, c.permission_overwrites])).toEqual(before);
      expect(await db.channelLock.count()).toBe(0);
    });

    it('restores a changed channel and recreates a deleted one, once', async () => {
      app = await startApp(db, discord);
      const guild = app.ctx.client.guilds.cache.get(GUILD_ID)!;
      const owner = await guild.members.fetch(OWNER_ID);
      await app.ctx.settings.update(GUILD_ID, OWNER_ID, 'test', ({ logging }) => {
        logging.defaultChannelId = SECRET_ID;
      });
      const snapshot = await app.ctx.snapshots.take(guild, 'MANUAL', OWNER_ID);

      const renamed = { ...discord.channels.get(TEXT_ID), name: 'hacked', topic: null };
      discord.channels.set(TEXT_ID, renamed);
      discord.send('CHANNEL_UPDATE', renamed);
      discord.send('CHANNEL_DELETE', discord.channels.get(SECRET_ID)!);
      discord.channels.delete(SECRET_ID);
      await settle(app);

      const { request, plan } = await app.ctx.recovery.request(guild, snapshot!.id, true, OWNER_ID);
      expect(plan.missing.map(({ name }) => name)).toEqual(['staff']);
      const outcome = await app.ctx.recovery.approve(guild, request!.id, owner);
      expect(outcome).toMatchObject({ restored: 1, recreated: 1, failed: [] });
      expect(discord.channels.get(TEXT_ID)).toMatchObject({ name: 'general', topic: 'Talk' });
      const staff = [...discord.channels.values()].find(({ name }) => name === 'staff')!;
      expect(staff.permission_overwrites).toHaveLength(2);
      expect(app.ctx.settings.get(GUILD_ID).logging.defaultChannelId).toBe(staff.id);
      await expect(app.ctx.recovery.approve(guild, request!.id, owner)).rejects.toThrow(/decided already/);
      expect(
        discord.calls.some(({ method, path }) => method === 'DELETE' && /^\/channels\/\d+$/.test(path)),
      ).toBe(false);
    });
  });

  describe('automatic moderation', () => {
    it('deletes a flood and times the sender out', async () => {
      app = await startApp(db, discord);
      await app.ctx.settings.update(GUILD_ID, OWNER_ID, 'test', ({ moderation }) => {
        moderation.antiSpam.enabled = true;
      });
      for (let i = 0; i < 7; i++) discord.send('MESSAGE_CREATE', discord.message(ALICE, `spam ${i}`));
      const record = await until(() => db.moderationCase.findFirst({ where: { status: 'APPLIED' } }));
      expect(record).toMatchObject({ type: 'TIMEOUT', source: 'AUTOMOD', targetId: ALICE });
      expect(discord.calls.filter(({ method }) => method === 'DELETE')).toHaveLength(7);
    });

    it('turns a ban made by hand into a case, once', async () => {
      app = await startApp(db, discord);
      const entry = {
        id: snowflake(),
        guild_id: GUILD_ID,
        action_type: 22,
        target_id: BOB,
        user_id: OWNER_ID,
        reason: 'By hand',
      };
      discord.send('GUILD_AUDIT_LOG_ENTRY_CREATE', entry);
      discord.send('GUILD_AUDIT_LOG_ENTRY_CREATE', entry);
      await until(async () => (await db.moderationCase.count()) > 0);
      await settle(app);
      expect(await db.moderationCase.findMany()).toMatchObject([
        { type: 'BAN', source: 'EXTERNAL', reason: 'By hand', moderatorId: OWNER_ID, targetId: BOB },
      ]);
      expect(await db.eventLog.count({ where: { type: 'audit.entry' } })).toBe(1);
    });
  });

  describe('members and privacy', () => {
    it('welcomes someone and records when they join and leave', async () => {
      app = await startApp(db, discord);
      await app.ctx.settings.update(GUILD_ID, OWNER_ID, 'test', ({ onboarding }) => {
        onboarding.welcomeChannelId = TEXT_ID;
      });
      const id = '400000000000000009';
      const joined = { ...discord.members.get(ALICE), user: user(id), joined_at: new Date().toISOString() };
      discord.send('GUILD_MEMBER_ADD', { ...joined, guild_id: GUILD_ID });
      const welcome = await until(() =>
        discord.calls.find(
          ({ method, path }) => method === 'POST' && path === `/channels/${TEXT_ID}/messages`,
        ),
      );
      expect(welcome.body.content).toContain(`<@${id}>`);
      expect(welcome.body.allowed_mentions).toEqual({ users: [id] });
      discord.send('GUILD_MEMBER_REMOVE', { guild_id: GUILD_ID, user: user(id) });
      const row = await until(() => db.member.findFirst({ where: { userId: id, leftAt: { not: null } } }));
      expect(row.joinCount).toBe(1);
    });

    it('deletes a member completely, except for moderation', async () => {
      discord.voiceStates = [voiceState(ALICE, VOICE_ID)];
      app = await startApp(db, discord);
      const id = warn(ALICE);
      await until(() => discord.replies(id)[0]);
      // Still in the write queue when the deletion starts.
      discord.send('MESSAGE_CREATE', discord.message(ALICE, 'delete me'));
      discord.send('MESSAGE_CREATE', discord.message(BOB, 'keep me'));
      await new Promise((resolve) => setTimeout(resolve, 60));
      await app.ctx.data.deleteMember(GUILD_ID, ALICE, ALICE);

      expect(await db.message.findMany()).toMatchObject([{ authorId: BOB }]);
      expect(await db.dailyUserStat.count({ where: { userId: ALICE } })).toBe(0);
      expect(await db.activitySession.count({ where: { userId: ALICE } })).toBe(0);
      expect(await db.moderationCase.count({ where: { targetId: ALICE } })).toBe(1);
      expect(await db.eventLog.count({ where: { userId: ALICE, category: { not: 'moderation' } } })).toBe(0);
    });
  });
});
