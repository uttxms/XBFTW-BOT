import { describe, expect, it } from 'vitest';
import {
  ALICE,
  BLUE_ROLE,
  BOB,
  channel,
  GENERAL,
  GUILD,
  HIDDEN,
  LOGS,
  LOUNGE,
  MOD,
  OTHER_GUILD,
  OWNER,
  RED_ROLE,
  role,
  snowflake,
  STAFF_ROOM,
  user,
  type FakeDiscord,
  type Json,
} from '../support/fake-discord.js';
import { textOf, useWorld } from '../support/world.js';

const world = useWorld();
const logPosts = () => world.discord.messagesIn(LOGS).map(textOf).join('\n');

describe('messages', () => {
  it('shows every version of a message, and that it was deleted', async () => {
    const post = world.discord.post(ALICE, 'first version');
    await world.settle();
    const second = world.discord.edit(post, 'second version');
    await world.settle();
    world.pass(1_000);
    world.discord.edit(second, 'third version');
    await world.settle();
    world.discord.delete(post.id);
    await world.settle();
    const link = `https://discord.com/channels/${GUILD}/${GENERAL}/${post.id}`;
    const { text, isPrivate } = await world.as(MOD).run('logs message', { message: link });
    expect(text).toMatch(
      /first version[^]*second version[^]*Latest version\*\*\nthird version[^]*\*\*Deleted\*\*/,
    );
    expect(isPrivate).toBe(true);
  });

  it('counts an event once when Discord sends it twice', async () => {
    const post = world.discord.post(ALICE, 'hello');
    world.discord.emit('MESSAGE_CREATE', post);
    const edited = world.discord.edit(post, 'hello!');
    world.discord.emit('MESSAGE_UPDATE', edited);
    world.discord.delete(post.id);
    world.discord.emit('MESSAGE_DELETE', { id: post.id, channel_id: GENERAL, guild_id: GUILD });
    await world.settle();
    expect(await world.db.dailyUserStat.findMany()).toMatchObject([
      { userId: ALICE, messages: 1, edits: 1, deletions: 1 },
    ]);
    expect(await world.db.messageRevision.count()).toBe(1);
  });

  it('does not take a link preview or a pin for an edit', async () => {
    const post = world.discord.post(ALICE, 'https://example.com');
    await world.settle();
    world.discord.emit('MESSAGE_UPDATE', { ...post, embeds: [{ title: 'Example' }] });
    world.discord.emit('MESSAGE_UPDATE', { ...post, pinned: true });
    await world.settle();
    expect(await world.db.messageRevision.count()).toBe(0);
  });

  it('does not show stored text to someone who cannot see the channel', async () => {
    const post = world.discord.post(ALICE, 'staff secret', { channel_id: STAFF_ROOM });
    await world.settle();
    const { text } = await world.as(MOD).run('logs message', { message: post.id });
    expect(text).toContain('You cannot see the channel');
    expect(text).not.toContain('secret');
    expect((await world.as(OWNER).run('logs message', { message: post.id })).text).toContain('staff secret');
  });

  it.each([
    ['hello', 'Paste a message id'],
    [snowflake(), 'I have no record of that message'],
  ])('explains why it cannot look up "%s"', async (message, answer) => {
    expect((await world.as(MOD).run('logs message', { message })).text).toContain(answer);
  });

  it('keeps text out of excluded channels, but still counts the message', async () => {
    await world.as(OWNER).run('settings content', { exclude: STAFF_ROOM });
    const post = world.discord.post(ALICE, 'hush', { channel_id: STAFF_ROOM });
    await world.settle();
    expect(await world.db.message.findMany()).toMatchObject([{ content: null, contentState: 'EXCLUDED' }]);
    expect((await world.as(OWNER).run('logs message', { message: post.id })).text).toContain('*not stored*');
  });

  it('stores nothing from a server that is not authorized', async () => {
    world.discord.post(ALICE, 'elsewhere', { guild_id: OTHER_GUILD, channel_id: '200000000000000099' });
    await world.settle();
    expect(await world.db.message.count()).toBe(0);
    expect(await world.db.guild.count()).toBe(1);
  });

  it('records a bulk deletion as one event and marks every message', async () => {
    const posts = [world.discord.post(ALICE, 'one'), world.discord.post(BOB, 'two')];
    await world.settle();
    world.discord.emit('MESSAGE_DELETE_BULK', {
      ids: posts.map(({ id }) => id),
      channel_id: GENERAL,
      guild_id: GUILD,
    });
    await world.settle();
    expect(await world.db.message.count({ where: { deletedAt: { not: null } } })).toBe(2);
    expect(await world.db.eventLog.findMany({ where: { category: 'messages' } })).toMatchObject([
      { type: 'message.bulk_delete', data: { count: 2 } },
    ]);
  });
});

describe('the log channel', () => {
  it('quotes edits and deletions, unless told not to', async () => {
    const owner = world.as(OWNER);
    await owner.run('settings log-channel', { channel: LOGS });
    await owner.run('settings content', { 'show-in-log-channel': true });
    const post = world.discord.post(ALICE, 'before');
    await world.settle();
    world.discord.edit(post, 'after');
    await world.settle();
    expect(logPosts()).toMatch(/\*\*Before:\*\* before\n\*\*After:\*\* after/);

    await owner.run('settings content', { 'show-in-log-channel': false });
    world.discord.post(ALICE, 'loud');
    const quiet = world.discord.post(ALICE, 'please do not quote');
    await world.settle();
    world.discord.delete(quiet.id);
    await world.settle();
    expect(logPosts()).toContain('Message deleted');
    expect(logPosts()).not.toContain('please do not quote');
  });

  it('never quotes an excluded channel', async () => {
    const owner = world.as(OWNER);
    await owner.run('settings log-channel', { channel: LOGS });
    await owner.run('settings content', { 'show-in-log-channel': true, exclude: STAFF_ROOM });
    const post = world.discord.post(ALICE, 'staff secret', { channel_id: STAFF_ROOM });
    await world.settle();
    world.discord.delete(post.id);
    await world.settle();
    expect(logPosts()).toContain('Message deleted');
    expect(logPosts()).not.toContain('staff secret');
  });

  it('leaves out busy categories until they get a channel of their own', async () => {
    const owner = world.as(OWNER);
    await owner.run('settings log-channel', { channel: LOGS });
    world.discord.presence(ALICE, 'online');
    await world.settle();
    expect(logPosts()).not.toContain(ALICE);
    await owner.run('settings log-channel', { channel: LOGS, category: 'presence' });
    world.discord.presence(ALICE, 'idle');
    await world.settle();
    expect(logPosts()).toMatch(new RegExp(`${ALICE}[^]*online → idle`));
  });

  it('refuses a channel that the bot cannot write in', async () => {
    const { discord } = world;
    discord.roles.set('300000000000000002', { ...discord.roles.get('300000000000000002'), permissions: '0' });
    discord.emit('GUILD_ROLE_UPDATE', { guild_id: GUILD, role: discord.roles.get('300000000000000002')! });
    await world.settle();
    expect((await world.as(OWNER).run('settings log-channel', { channel: STAFF_ROOM })).text).toContain(
      'I need to view, write',
    );
  });

  it('keeps recording when the log channel stops working', async () => {
    await world.as(OWNER).run('settings log-channel', { channel: LOGS });
    world.discord.refuse('POST', new RegExp(`/channels/${LOGS}/messages`), 50_013);
    world.discord.updateMember(ALICE, { nick: 'Ally' });
    await world.settle();
    expect(await world.db.eventLog.count({ where: { type: 'member.nickname' } })).toBe(1);
  });
});

/** What happens in the server, and the entry it should leave in the event log. */
const emoji = (name: string) => ({
  id: '500000000000000001',
  name,
  roles: [],
  managed: false,
  available: true,
  animated: false,
  require_colons: true,
});
const thread = (extra: Json = {}) => ({
  id: '200000000000000050',
  guild_id: GUILD,
  parent_id: GENERAL,
  owner_id: ALICE,
  type: 11,
  name: 'Plans',
  last_message_id: null,
  thread_metadata: {
    archived: false,
    locked: false,
    auto_archive_duration: 60,
    archive_timestamp: new Date().toISOString(),
    ...extra,
  },
});
const meetup = (extra: Json = {}) => ({
  id: '500000000000000002',
  guild_id: GUILD,
  channel_id: LOUNGE,
  creator_id: OWNER,
  name: 'Game night',
  description: null,
  scheduled_start_time: '2030-01-01T20:00:00.000Z',
  scheduled_end_time: null,
  privacy_level: 2,
  status: 1,
  entity_type: 2,
  entity_id: null,
  entity_metadata: null,
  ...extra,
});
const stage = (topic: string) => ({
  id: '500000000000000003',
  guild_id: GUILD,
  channel_id: LOUNGE,
  topic,
  privacy_level: 2,
  discoverable_disabled: true,
});
const invite = {
  code: 'abc',
  guild_id: GUILD,
  channel_id: GENERAL,
  inviter: user(ALICE),
  max_uses: 5,
  max_age: 3600,
  uses: 0,
  temporary: false,
  type: 0,
  created_at: new Date().toISOString(),
};
const rule = (enabled: boolean) => ({
  id: '500000000000000004',
  guild_id: GUILD,
  name: 'No slurs',
  creator_id: OWNER,
  event_type: 1,
  trigger_type: 1,
  trigger_metadata: { keyword_filter: ['x'] },
  actions: [{ type: 1, metadata: {} }],
  enabled,
  exempt_roles: [],
  exempt_channels: [],
});
const reaction = {
  user_id: BOB,
  channel_id: GENERAL,
  message_id: '1100000000000000000',
  guild_id: GUILD,
  emoji: { id: null, name: '👍' },
};

type Case = [what: string, happens: (discord: FakeDiscord) => void, logged: Record<string, Json>];
const SERVER_EVENTS: Case[] = [
  [
    'a role is made, changed and removed',
    (discord) => {
      const made = role('300000000000000009', 'VIP', 1, 0n);
      discord.emit('GUILD_ROLE_CREATE', { guild_id: GUILD, role: made });
      discord.emit('GUILD_ROLE_UPDATE', {
        guild_id: GUILD,
        role: { ...made, name: 'Legends', permissions: '4' },
      });
      discord.emit('GUILD_ROLE_DELETE', { guild_id: GUILD, role_id: made.id });
    },
    {
      'role.create': { name: 'VIP' },
      'role.update': { name: { from: 'VIP', to: 'Legends' }, permissionsAdded: ['BanMembers'] },
      'role.delete': { name: 'Legends' },
    },
  ],
  [
    'a channel is made, changed and removed',
    (discord) => {
      const made = channel('200000000000000060', 'news');
      discord.channels.set('200000000000000060', made);
      discord.emit('CHANNEL_CREATE', made);
      discord.updateChannel('200000000000000060', { name: 'updates', rate_limit_per_user: 5 });
      discord.deleteChannel('200000000000000060');
    },
    {
      'channel.create': { name: 'news', type: 'GuildText' },
      'channel.update': { name: { from: 'news', to: 'updates' }, slowmodeSeconds: { from: 0, to: 5 } },
      'channel.delete': { name: 'updates' },
    },
  ],
  [
    'channel permissions change',
    (discord) =>
      void discord.updateChannel(GENERAL, {
        permission_overwrites: [
          { id: RED_ROLE, type: 0, allow: '0', deny: '2048' },
          { id: ALICE, type: 1, allow: '1024', deny: '0' },
        ],
      }),
    {
      'channel.permissions': {
        [`<@&${RED_ROLE}>`]: { denied: ['SendMessages'] },
        [`<@${ALICE}>`]: { allowed: ['ViewChannel'] },
      },
    },
  ],
  [
    'a hidden channel becomes visible, without comparing it to its mask',
    (discord) => void discord.updateChannel(HIDDEN, { name: 'council', flags: 0, permission_overwrites: [] }),
    {
      'channel.visibility': { visibleToBot: true },
    },
  ],
  [
    'a thread lives and dies',
    (discord) => {
      discord.emit('THREAD_CREATE', { ...thread(), newly_created: true });
      discord.emit('THREAD_UPDATE', thread({ archived: true, locked: true }));
      discord.emit('THREAD_DELETE', {
        id: '200000000000000050',
        guild_id: GUILD,
        parent_id: GENERAL,
        type: 11,
      });
    },
    {
      'thread.create': { name: 'Plans' },
      'thread.update': { archived: { from: false, to: true }, locked: { from: false, to: true } },
      'thread.delete': { name: 'Plans' },
    },
  ],
  [
    'a member changes',
    (discord) =>
      void discord.updateMember(ALICE, {
        nick: 'Ally',
        roles: [BLUE_ROLE],
        premium_since: '2026-01-01T00:00:00.000Z',
        communication_disabled_until: '2099-01-01T00:00:00.000Z',
      }),
    {
      'member.nickname': { nickname: { from: null, to: 'Ally' } },
      'member.roles': { added: [`<@&${BLUE_ROLE}>`], removed: [] },
      'member.boost': { since: { from: null, to: '2026-01-01T00:00:00.000Z' } },
      'member.timeout': { until: { from: null, to: '2099-01-01T00:00:00.000Z' } },
    },
  ],
  [
    'someone renames themselves',
    (discord) => discord.updateMember(ALICE, { user: { ...user(ALICE), username: 'alicia' } }),
    { 'member.profile': { username: { from: 'alice', to: 'alicia' } } },
  ],
  [
    'someone joins and leaves',
    (discord) => {
      discord.join('400000000000000050');
      discord.leave('400000000000000050');
    },
    {
      'member.join': { username: 'user050', bot: false },
      'member.leave': { username: 'user050', roleIds: [GUILD] },
    },
  ],
  [
    'someone is banned and unbanned',
    (discord) => {
      discord.emit('GUILD_BAN_ADD', { guild_id: GUILD, user: user(BOB) });
      discord.emit('GUILD_BAN_REMOVE', { guild_id: GUILD, user: user(BOB) });
    },
    { 'member.ban': {}, 'member.unban': {} },
  ],
  [
    'the server is renamed',
    (discord) => discord.updateGuild({ name: 'New home', verification_level: 2 }),
    {
      'server.update': { name: { from: 'Home', to: 'New home' }, verificationLevel: { from: 0, to: 2 } },
    },
  ],
  [
    'emoji are added, renamed and removed',
    (discord) => {
      for (const emojis of [[emoji('wave')], [emoji('hello')], []])
        discord.emit('GUILD_EMOJIS_UPDATE', { guild_id: GUILD, emojis });
    },
    {
      'expression.create': { kind: 'emoji', name: 'wave' },
      'expression.update': { kind: 'emoji', name: { from: 'wave', to: 'hello' } },
      'expression.delete': { kind: 'emoji', name: 'hello' },
    },
  ],
  [
    'an invite is made and removed',
    (discord) => {
      discord.emit('INVITE_CREATE', invite);
      discord.emit('INVITE_DELETE', { code: 'abc', guild_id: GUILD, channel_id: GENERAL });
    },
    { 'invite.create': { code: 'abc', maxUses: 5, maxAgeSeconds: 3600 }, 'invite.delete': { code: 'abc' } },
  ],
  [
    'a scheduled event is planned, joined, moved and called off',
    (discord) => {
      discord.emit('GUILD_SCHEDULED_EVENT_CREATE', meetup());
      discord.emit('GUILD_SCHEDULED_EVENT_USER_ADD', {
        guild_scheduled_event_id: meetup().id,
        user_id: ALICE,
        guild_id: GUILD,
      });
      discord.emit('GUILD_SCHEDULED_EVENT_UPDATE', meetup({ status: 2 }));
      discord.emit('GUILD_SCHEDULED_EVENT_DELETE', meetup());
    },
    {
      'scheduled_event.create': { name: 'Game night', startsAt: '2030-01-01T20:00:00.000Z' },
      'scheduled_event.interest': { interested: true },
      'scheduled_event.update': { status: { from: 'Scheduled', to: 'Active' } },
      'scheduled_event.delete': { name: 'Game night' },
    },
  ],
  [
    'a stage opens, changes topic and closes',
    (discord) => {
      discord.emit('STAGE_INSTANCE_CREATE', stage('Q&A'));
      discord.emit('STAGE_INSTANCE_UPDATE', stage('Music'));
      discord.emit('STAGE_INSTANCE_DELETE', stage('Music'));
    },
    {
      'stage.create': { topic: 'Q&A' },
      'stage.update': { topic: { from: 'Q&A', to: 'Music' } },
      'stage.delete': { topic: 'Music' },
    },
  ],
  [
    'webhooks and integrations change',
    (discord) => {
      discord.emit('WEBHOOKS_UPDATE', { guild_id: GUILD, channel_id: GENERAL });
      discord.emit('GUILD_INTEGRATIONS_UPDATE', { guild_id: GUILD });
    },
    { 'webhook.update': {}, 'server.integrations': {} },
  ],
  [
    "Discord's own AutoMod is set up and acts",
    (discord) => {
      discord.emit('AUTO_MODERATION_RULE_CREATE', rule(true));
      discord.emit('AUTO_MODERATION_RULE_UPDATE', rule(false));
      discord.emit('AUTO_MODERATION_ACTION_EXECUTION', {
        guild_id: GUILD,
        action: { type: 1, metadata: {} },
        rule_id: rule(true).id,
        rule_trigger_type: 1,
        user_id: ALICE,
        channel_id: GENERAL,
        content: 'the bad word',
        matched_keyword: 'x',
        matched_content: 'x',
      });
      discord.emit('AUTO_MODERATION_RULE_DELETE', rule(false));
    },
    {
      'automod_rule.create': { name: 'No slurs' },
      'automod_rule.update': { enabled: { from: true, to: false } },
      'moderation.discord_automod': { rule: 'No slurs' },
      'automod_rule.delete': { name: 'No slurs' },
    },
  ],
  [
    'someone reacts and takes it back',
    (discord) => {
      discord.emit('MESSAGE_REACTION_ADD', { ...reaction, member: discord.members.get(BOB)! });
      discord.emit('MESSAGE_REACTION_REMOVE', reaction);
      discord.emit('CHANNEL_PINS_UPDATE', { guild_id: GUILD, channel_id: GENERAL, last_pin_timestamp: null });
    },
    { 'reaction.add': { emoji: '👍' }, 'reaction.remove': { emoji: '👍' }, 'message.pins': {} },
  ],
  [
    'someone moves between calls and mutes',
    (discord) => {
      discord.voice(ALICE, LOUNGE);
      discord.voice(ALICE, LOUNGE, { self_mute: true });
      discord.voice(ALICE, '200000000000000061', { self_mute: true });
      discord.voice(ALICE, null);
    },
    {
      'voice.join': {},
      'voice.state': { selfMuted: { from: false, to: true } },
      'voice.move': { fromChannelId: LOUNGE, toChannelId: '200000000000000061' },
      'voice.leave': {},
    },
  ],
  [
    'someone does something in the audit log',
    (discord) =>
      discord.emit('GUILD_AUDIT_LOG_ENTRY_CREATE', {
        id: snowflake(),
        guild_id: GUILD,
        action_type: 11,
        target_id: GENERAL,
        user_id: OWNER,
        reason: 'Tidy',
        changes: [{ key: 'name', old_value: 'chat', new_value: 'general' }],
      }),
    {
      'audit.entry': {
        action: 'Channel update',
        reason: 'Tidy',
        target: `<#${GENERAL}>`,
        name: { from: 'chat', to: 'general' },
      },
    },
  ],
];

describe('server events', () => {
  it.each(SERVER_EVENTS)('are recorded when %s', async (_what, happens, logged) => {
    happens(world.discord);
    await world.settle();
    const rows = await world.db.eventLog.findMany({ where: { type: { in: Object.keys(logged) } } });
    expect(Object.fromEntries(rows.map(({ type, data }) => [type, data]))).toMatchObject(logged);
    // Message text belongs in the message archive only, so that deleting it there is enough.
    expect(JSON.stringify(rows.map(({ data }) => data))).not.toContain('bad word');
  });
});

describe('/logs search', () => {
  it('filters by member, channel and category, and turns pages', async () => {
    for (let index = 0; index < 10; index++) world.discord.updateMember(ALICE, { nick: `Name ${index}` });
    world.discord.updateMember(BOB, { nick: 'Bobby' });
    world.discord.updateChannel(GENERAL, { topic: 'News' });
    await world.settle();
    const mod = world.as(MOD);
    const first = await mod.run('logs search', { member: ALICE });
    expect(first.text).toContain('Nickname: Name 8 → Name 9');
    expect(first.text).not.toContain('Bobby');
    const second = await first.press('Next');
    expect(second.text).toMatch(/none → Name 0[^]*Page 2/);
    expect((await mod.run('logs search', { channel: GENERAL })).text).toContain('Topic: Talk → News');
    const server = await mod.run('logs search', { category: 'server' });
    expect(server.text).toContain('Channel changed');
    expect(server.text).not.toContain('Name');
    expect((await mod.run('logs search', { category: 'onboarding' })).text).toContain('Nothing matches');
  });

  it('is not for members, and neither are its buttons', async () => {
    for (let index = 0; index < 10; index++) world.discord.updateMember(ALICE, { nick: `Name ${index}` });
    await world.settle();
    expect((await world.as(BOB).run('logs search')).text).toContain('You need **Manage Server**');
    const log = await world.as(MOD).run('logs search');
    expect((await log.press('Next', BOB)).text).toContain('You need **Manage Server**');
  });
});
