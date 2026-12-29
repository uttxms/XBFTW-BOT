import type { AddressInfo } from 'node:net';
import { PermissionsBitField, type ClientOptions } from 'discord.js';
import { WebSocketServer, type WebSocket } from 'ws';

export type Json = Record<string, unknown>;

export const BOT = '900000000000000001';
export const GUILD = '100000000000000001';
export const OTHER_GUILD = '100000000000000002';

export const GENERAL = '200000000000000001';
export const STAFF_ROOM = '200000000000000002';
export const LOUNGE = '200000000000000003';
export const HIDDEN = '200000000000000004';
export const LOGS = '200000000000000005';
const ELSEWHERE = '200000000000000099';

export const MOD_ROLE = '300000000000000001';
export const BOT_ROLE = '300000000000000002';
export const RED_ROLE = '300000000000000003';
export const BLUE_ROLE = '300000000000000004';

/** Owns the server and the bot. */
export const OWNER = '400000000000000001';
export const ALICE = '400000000000000002';
export const BOB = '400000000000000003';
/** Has the moderator role, and is not an administrator. */
export const MOD = '400000000000000004';

const NAMES: Record<string, string> = {
  [BOT]: 'xbftw',
  [OWNER]: 'owner',
  [ALICE]: 'alice',
  [BOB]: 'bob',
  [MOD]: 'mod',
};
const EPOCH = 1_420_070_400_000n;
let sequence = 0n;

/** An id that carries a time, like the ones Discord makes. */
export const snowflake = (at = Date.now()): string =>
  String(((BigInt(at) - EPOCH) << 22n) + (++sequence % 4_194_304n));

export const user = (id: string): Json => ({
  id,
  username: NAMES[id] ?? `user${id.slice(-3)}`,
  global_name: null,
  discriminator: '0',
  avatar: 'a1b2c3',
  bot: id === BOT,
});

export interface Member extends Json {
  user: Json;
  roles: string[];
}

export const member = (id: string, roles: string[] = [], extra: Json = {}): Member => ({
  user: user(id),
  roles,
  joined_at: '2025-01-01T00:00:00.000Z',
  deaf: false,
  mute: false,
  flags: 0,
  nick: null,
  pending: false,
  premium_since: null,
  communication_disabled_until: null,
  ...extra,
});

export const role = (
  id: string,
  name: string,
  position: number,
  permissions: bigint,
  extra: Json = {},
): Json => ({
  id,
  name,
  position,
  permissions: String(permissions),
  color: 0,
  colors: { primary_color: 0, secondary_color: null, tertiary_color: null },
  hoist: false,
  managed: false,
  mentionable: false,
  flags: 0,
  ...extra,
});

export const channel = (id: string, name: string, type = 0, extra: Json = {}): Json => ({
  id,
  guild_id: GUILD,
  name,
  type,
  position: 0,
  parent_id: null,
  permission_overwrites: [],
  flags: 0,
  nsfw: false,
  topic: null,
  rate_limit_per_user: 0,
  last_message_id: null,
  ...extra,
});

const permissions = (...names: ConstructorParameters<typeof PermissionsBitField>[0][]) =>
  PermissionsBitField.resolve(names as never);
const EVERYONE = permissions(
  'ViewChannel',
  'SendMessages',
  'ReadMessageHistory',
  'AddReactions',
  'Connect',
  'Speak',
);
const MODERATOR = permissions(
  'ModerateMembers',
  'KickMembers',
  'BanMembers',
  'ManageMessages',
  'ManageGuild',
  'ManageRoles',
  'ManageChannels',
);

export interface Post extends Json {
  id: string;
  channel_id: string;
  embeds: Json[];
  components: Json[];
  files: Record<string, string>;
}

/** What someone sees after using a command, button or form. */
export interface Exchange {
  post: Post | null;
  modal: Json | null;
  choices: Json[] | null;
  waiting: boolean;
  ephemeral: boolean;
}

interface Refusal {
  method: string;
  path: RegExp;
  code: number;
}

/**
 * Discord as far as this bot uses it: one server that remembers its members, roles, channels, messages and
 * bans, and reports every change on the gateway. discord.js itself runs unmodified against it.
 */
export class FakeDiscord {
  readonly requests: Array<{ method: string; path: string; body: Json }> = [];
  readonly directMessages: Array<{ userId: string; body: Json }> = [];
  readonly members = new Map<string, Member>(
    [member(BOT, [BOT_ROLE]), member(OWNER), member(ALICE), member(BOB), member(MOD, [MOD_ROLE])].map(
      (entry) => [entry.user.id as string, entry],
    ),
  );
  readonly roles = new Map<string, Json>(
    [
      role(GUILD, '@everyone', 0, EVERYONE),
      role(RED_ROLE, 'Red', 1, 0n),
      role(BLUE_ROLE, 'Blue', 2, 0n),
      role(MOD_ROLE, 'Mods', 3, MODERATOR),
      role(BOT_ROLE, 'Bot', 9, permissions('Administrator')),
    ].map((entry) => [entry.id as string, entry]),
  );
  readonly channels = new Map<string, Json>(
    [
      channel(GENERAL, 'general', 0, { topic: 'Talk' }),
      channel(STAFF_ROOM, 'staff', 0, {
        permission_overwrites: [
          { id: GUILD, type: 0, allow: '0', deny: '1024' },
          { id: ALICE, type: 1, allow: '3072', deny: '0' },
        ],
      }),
      channel(LOUNGE, 'Lounge', 2, { bitrate: 64_000, user_limit: 0 }),
      channel(LOGS, 'bot-logs'),
      // How Discord shows a channel that the bot may not view.
      channel(HIDDEN, '___hidden___', 0, {
        flags: 1 << 17,
        permission_overwrites: [{ id: GUILD, type: 0, allow: '0', deny: '1024' }],
      }),
    ].map((entry) => [entry.id as string, entry]),
  );
  readonly bans = new Map<string, string | null>();
  private voiceStates: Json[] = [];
  private presences: Json[] = [];
  /** Members who do not accept direct messages. */
  readonly closedDirectMessages = new Set<string>();

  /** What the bot shows as its own status. A new session starts without one. */
  botPresence: Json | null = null;

  private readonly posts = new Map<string, Post>();
  private readonly exchanges = new Map<string, Exchange>();
  private readonly refusals: Refusal[] = [];
  private readonly server = new WebSocketServer({ port: 0 });
  private socket: WebSocket | undefined;
  private resumable = true;
  private seq = 0;

  constructor() {
    this.server.on('connection', (socket) => {
      this.socket = socket;
      socket.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 45_000 } }));
      socket.on('message', (raw: Buffer) =>
        this.receive(JSON.parse(raw.toString()) as { op: number; d: Json }),
      );
    });
  }

  get clientOptions(): Partial<ClientOptions> {
    return {
      rest: { makeRequest: async (url, init) => await this.respond(url, init), retries: 0 },
    };
  }

  /** Sends a gateway event. */
  emit(type: string, data: Json): void {
    this.socket?.send(JSON.stringify({ op: 0, t: type, s: ++this.seq, d: data }));
  }

  /** Drops the connection. The client reconnects, and either resumes or has to start over. */
  disconnect({ resumable }: { resumable: boolean }): void {
    this.resumable = resumable;
    this.socket?.close(4000);
  }

  /** Makes Discord answer matching requests with an error, such as 50013 for missing permissions. */
  refuse(method: string, path: RegExp, code: number): void {
    this.refusals.push({ method, path, code });
  }

  /** Ends every refusal. */
  allowAll(): void {
    this.refusals.length = 0;
  }

  async close(): Promise<void> {
    for (const socket of this.server.clients) socket.terminate();
    await new Promise((resolve) => this.server.close(resolve));
  }

  /** With a channel, the exceptions for that person in it count too. */
  permissionsOf(userId: string, channelId?: string): bigint {
    if (userId === OWNER) return PermissionsBitField.All;
    const held = [GUILD, ...(this.members.get(userId)?.roles ?? [])];
    const own = ((this.channels.get(channelId ?? '')?.permission_overwrites ?? []) as Json[]).find(
      ({ id }) => id === userId,
    );
    return held.reduce(
      (sum, id) => sum | BigInt((this.roles.get(id)?.permissions as string | undefined) ?? 0),
      BigInt((own?.allow as string | undefined) ?? 0),
    );
  }

  messagesIn(channelId: string): Post[] {
    return [...this.posts.values()].filter((post) => post.channel_id === channelId);
  }

  /** Puts a message in a channel. With `quiet`, nobody is told, as when the bot is offline. */
  post(
    authorId: string,
    content: string,
    { quiet = false, ...extra }: Json & { quiet?: boolean } = {},
  ): Post {
    const id = snowflake(typeof extra.timestamp === 'string' ? Date.parse(extra.timestamp) : undefined);
    const post: Post = {
      id,
      channel_id: GENERAL,
      guild_id: GUILD,
      author: user(authorId),
      member: { ...this.members.get(authorId), user: undefined },
      content,
      timestamp: new Date().toISOString(),
      edited_timestamp: null,
      tts: false,
      mention_everyone: false,
      mentions: [],
      mention_roles: [],
      attachments: [],
      embeds: [],
      components: [],
      pinned: false,
      type: 0,
      files: {},
      ...extra,
    };
    this.posts.set(id, post);
    const home = this.channels.get(post.channel_id);
    if (home) home.last_message_id = id;
    if (!quiet) this.emit('MESSAGE_CREATE', post);
    return post;
  }

  edit(post: Post, content: string): Post {
    const edited = { ...post, content, edited_timestamp: new Date().toISOString() };
    this.posts.set(post.id, edited);
    this.emit('MESSAGE_UPDATE', edited);
    return edited;
  }

  delete(id: string): void {
    const post = this.posts.get(id);
    if (!post) return;
    this.posts.delete(id);
    this.emit('MESSAGE_DELETE', { id, channel_id: post.channel_id, guild_id: GUILD });
  }

  updateMember(id: string, change: Json): Member {
    const updated = { ...this.members.get(id)!, ...change };
    this.members.set(id, updated);
    this.emit('GUILD_MEMBER_UPDATE', { guild_id: GUILD, ...updated });
    return updated;
  }

  updateChannel(id: string, change: Json): Json {
    const updated = { ...this.channels.get(id), ...change };
    this.channels.set(id, updated);
    this.emit('CHANNEL_UPDATE', updated);
    return updated;
  }

  deleteChannel(id: string): void {
    const gone = this.channels.get(id)!;
    this.channels.delete(id);
    this.emit('CHANNEL_DELETE', gone);
  }

  join(id: string, extra: Json = {}): void {
    const joined = member(id, [], { joined_at: new Date().toISOString(), ...extra });
    this.members.set(id, joined);
    this.emit('GUILD_MEMBER_ADD', { guild_id: GUILD, ...joined });
  }

  leave(id: string): void {
    this.members.delete(id);
    this.emit('GUILD_MEMBER_REMOVE', { guild_id: GUILD, user: user(id) });
  }

  /** Starts an interaction. The returned exchange fills in as the bot answers. */
  interact(
    userId: string,
    type: number,
    data: Json,
    source: { message?: Post; channelId?: string } = {},
  ): Exchange {
    const id = snowflake();
    const channelId = source.message?.channel_id ?? source.channelId ?? GENERAL;
    const exchange: Exchange = { post: null, modal: null, choices: null, waiting: true, ephemeral: false };
    this.exchanges.set(id, exchange);
    this.sources.set(id, source.message ?? null);
    this.emit('INTERACTION_CREATE', {
      id,
      application_id: BOT,
      type,
      token: `token-${id}`,
      version: 1,
      guild_id: GUILD,
      channel_id: channelId,
      channel: this.channels.get(channelId),
      member: { ...this.members.get(userId), permissions: String(this.permissionsOf(userId, channelId)) },
      app_permissions: String(PermissionsBitField.All),
      locale: 'en-US',
      guild_locale: 'en-US',
      entitlements: [],
      authorizing_integration_owners: {},
      context: 0,
      attachment_size_limit: 20_971_520,
      data,
      ...(source.message && { message: source.message }),
    });
    return exchange;
  }
  private readonly sources = new Map<string, Post | null>();

  private guild(id: string): Json {
    const own = id === GUILD;
    return {
      id,
      name: own ? 'Home' : 'Elsewhere',
      owner_id: OWNER,
      unavailable: false,
      large: false,
      member_count: this.members.size,
      members: [...this.members.values()],
      channels: own ? [...this.channels.values()] : [channel(ELSEWHERE, 'general', 0, { guild_id: id })],
      roles: own ? [...this.roles.values()] : [role(id, '@everyone', 0, EVERYONE)],
      threads: [],
      emojis: [],
      stickers: [],
      features: [],
      stage_instances: [],
      guild_scheduled_events: [],
      soundboard_sounds: [],
      voice_states: own ? this.voiceStates : [],
      presences: own ? this.presences : [],
      premium_tier: 0,
      verification_level: 0,
      explicit_content_filter: 0,
      mfa_level: 0,
    };
  }

  /** Moves someone to a voice channel, or out of voice with null. */
  voice(userId: string, channelId: string | null, extra: Json = {}): void {
    const state = {
      guild_id: GUILD,
      user_id: userId,
      channel_id: channelId,
      member: this.members.get(userId),
      session_id: `voice-${userId}`,
      deaf: false,
      mute: false,
      self_deaf: false,
      self_mute: false,
      self_video: false,
      suppress: false,
      request_to_speak_timestamp: null,
      ...extra,
    };
    this.voiceStates = this.voiceStates.filter((other) => other.user_id !== userId);
    if (channelId) this.voiceStates.push(state);
    this.emit('VOICE_STATE_UPDATE', state);
  }

  /** Changes someone's status and the games they play. */
  presence(userId: string, status: 'online' | 'idle' | 'dnd' | 'offline', games: string[] = []): void {
    const state = {
      guild_id: GUILD,
      user: { id: userId },
      status,
      activities: games.map((name) => ({ id: name, name, type: 0, created_at: 0 })),
      client_status: status === 'offline' ? {} : { desktop: status },
    };
    this.presences = this.presences.filter((other) => (other.user as Json).id !== userId);
    if (status !== 'offline') this.presences.push(state);
    this.emit('PRESENCE_UPDATE', state);
  }

  /** Reports a change to the server itself. */
  updateGuild(change: Json): void {
    this.emit('GUILD_UPDATE', { ...this.guild(GUILD), ...change });
  }

  private receive({ op, d }: { op: number; d: Json }): void {
    if (op === 1) this.socket?.send(JSON.stringify({ op: 11 }));
    else if (op === 2) {
      this.seq = 0;
      this.botPresence = (d.presence as Json | undefined) ?? null;
      this.emit('READY', {
        v: 10,
        user: user(BOT),
        guilds: [GUILD, OTHER_GUILD].map((id) => ({ id, unavailable: true })),
        session_id: 'session',
        resume_gateway_url: this.url,
        application: { id: BOT, flags: 0 },
      });
      this.emit('GUILD_CREATE', this.guild(GUILD));
      this.emit('GUILD_CREATE', this.guild(OTHER_GUILD));
    } else if (op === 3) {
      this.botPresence = d;
    } else if (op === 6) {
      if (this.resumable) this.emit('RESUMED', {});
      else this.socket?.send(JSON.stringify({ op: 9, d: false }));
    } else if (op === 8) {
      this.emit('GUILD_MEMBERS_CHUNK', {
        guild_id: d.guild_id,
        members: [...this.members.values()],
        chunk_index: 0,
        chunk_count: 1,
        nonce: d.nonce,
      });
    }
  }

  private get url(): string {
    return `ws://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  private async respond(url: string, init: { method?: string; body?: unknown }): Promise<Response> {
    const { pathname, searchParams } = new URL(url);
    const path = pathname.replace(/^\/api\/v\d+/, '');
    const method = init.method ?? 'GET';
    // Messages with files are sent as a form, with the message itself in one field.
    const form = init.body instanceof FormData ? init.body : null;
    const text = form ? form.get('payload_json') : init.body;
    const body = typeof text === 'string' ? (JSON.parse(text) as Json) : {};
    const files: Record<string, string> = {};
    for (const [, value] of form ?? []) if (value instanceof File) files[value.name] = await value.text();
    this.requests.push({ method, path, body });

    const json = (status: number, value: unknown) =>
      new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
    const refused = this.refusals.find((rule) => rule.method === method && rule.path.test(path));
    if (refused) return json(403, { code: refused.code, message: 'Refused' });
    const result = this.route(method, path, body, files, searchParams);
    if (result instanceof NotFound) return json(404, { code: result.code, message: 'Unknown' });
    return result === null ? new Response(null, { status: 204 }) : json(200, result);
  }

  private route(
    method: string,
    path: string,
    body: Json,
    files: Record<string, string>,
    query: URLSearchParams,
  ): unknown {
    const [, scope = '', id = '', kind = '', target = '', detail = '', roleId = ''] = path.split('/');
    switch (scope) {
      case 'gateway':
        return {
          url: this.url,
          shards: 1,
          session_start_limit: { total: 1000, remaining: 1000, reset_after: 0, max_concurrency: 1 },
        };
      case 'interactions':
        return this.callback(id, Number(body.type), (body.data ?? {}) as Json);
      case 'webhooks':
        return this.reply(kind.replace('token-', ''), body, files);
      case 'users':
        return path === '/users/@me/channels' ? { id: `dm${String(body.recipient_id)}`, type: 1 } : user(id);
      case 'channels':
        if (id.startsWith('dm')) return this.directMessage(id.slice(2), body);
        return kind === 'messages' || kind === 'pins'
          ? this.messageRoute(method, id, target, detail, body, query)
          : this.channelRoute(method, id, body);
      case 'guilds':
        return this.guildRoute(method, kind, target, detail, roleId, body);
      default:
        return null;
    }
  }

  private callback(id: string, type: number, data: Json): null {
    const exchange = this.exchanges.get(id)!;
    const source = this.sources.get(id) ?? null;
    if (type === 8) exchange.choices = data.choices as Json[];
    else if (type === 9) exchange.modal = data;
    else if (type === 6 || type === 7) {
      exchange.post = source;
      if (type === 7) Object.assign(source!, data);
    } else {
      exchange.ephemeral = Boolean(Number(data.flags ?? 0) & 64);
      exchange.post = this.newReply(data);
    }
    exchange.waiting = type === 5 || type === 6;
    return null;
  }

  private newReply(data: Json): Post {
    return {
      ...this.post(BOT, '', { quiet: true, channel_id: 'reply' }),
      channel_id: GENERAL,
      embeds: [],
      components: [],
      ...data,
    };
  }

  private reply(id: string, body: Json, files: Record<string, string>): Post {
    const exchange = this.exchanges.get(id)!;
    exchange.post ??= this.newReply({});
    Object.assign(exchange.post, body, { files: { ...exchange.post.files, ...files } });
    exchange.waiting = false;
    return exchange.post;
  }

  private directMessage(userId: string, body: Json): unknown {
    if (this.closedDirectMessages.has(userId)) return new NotFound(50_007);
    this.directMessages.push({ userId, body });
    return { ...this.newReply(body), channel_id: `dm${userId}`, guild_id: undefined };
  }

  private messageRoute(
    method: string,
    channelId: string,
    target: string,
    detail: string,
    body: Json,
    query: URLSearchParams,
  ): unknown {
    if (target === 'bulk-delete') {
      for (const id of body.messages as string[]) this.posts.delete(id);
      this.emit('MESSAGE_DELETE_BULK', { ids: body.messages, channel_id: channelId, guild_id: GUILD });
      return null;
    }
    const pinned = this.posts.get(detail || target);
    if (method === 'PUT') {
      if (pinned) pinned.pinned = true;
      return null;
    }
    if (method === 'POST')
      return this.post(BOT, String((body.content as string | undefined) ?? ''), {
        ...body,
        content: body.content ?? '',
        channel_id: channelId,
      });
    if (target) {
      const post = this.posts.get(target);
      if (!post) return new NotFound(10_008);
      if (method === 'DELETE') this.delete(target);
      if (method === 'PATCH') Object.assign(post, body);
      return method === 'DELETE' ? null : post;
    }
    const after = query.get('after');
    const before = query.get('before');
    const matching = this.messagesIn(channelId)
      .filter(({ id }) => (!after || BigInt(id) > BigInt(after)) && (!before || BigInt(id) < BigInt(before)))
      .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? 1 : -1));
    const limit = Number(query.get('limit') ?? 50);
    return after ? matching.slice(-limit) : matching.slice(0, limit);
  }

  private channelRoute(method: string, id: string, body: Json): unknown {
    if (!this.channels.has(id)) return new NotFound(10_003);
    return method === 'PATCH' ? this.updateChannel(id, body) : this.channels.get(id);
  }

  private guildRoute(
    method: string,
    kind: string,
    target: string,
    detail: string,
    roleId: string,
    body: Json,
  ): unknown {
    if (kind === 'threads') return { threads: [], members: [] };
    if (kind === 'channels' && method === 'POST') {
      const created = channel(snowflake(), String(body.name), Number(body.type), body);
      this.channels.set(created.id as string, created);
      this.emit('CHANNEL_CREATE', created);
      return created;
    }
    if (kind === 'bans') return this.banRoute(method, target);
    if (kind !== 'members') return null;
    const current = this.members.get(target);
    if (!current) return new NotFound(10_007);
    if (detail === 'roles') {
      const others = current.roles.filter((id) => id !== roleId);
      this.updateMember(target, { roles: method === 'PUT' ? [...others, roleId] : others });
      return null;
    }
    if (method === 'DELETE') {
      this.leave(target);
      return null;
    }
    if (method !== 'PATCH') return current;
    // Everyone has the role of the server itself, so Discord leaves it out of the list.
    const roles = (body.roles as string[] | undefined)?.filter((id) => id !== GUILD);
    return this.updateMember(target, { ...body, ...(roles && { roles }) });
  }

  private banRoute(method: string, target: string): unknown {
    const entry = (id: string) => ({ user: user(id), reason: this.bans.get(id) ?? null });
    if (method === 'GET' && !target) return [...this.bans.keys()].map(entry);
    if (method === 'PUT') {
      this.bans.set(target, null);
      if (this.members.has(target)) this.leave(target);
      this.emit('GUILD_BAN_ADD', { guild_id: GUILD, user: user(target) });
      return null;
    }
    if (!this.bans.has(target)) return new NotFound(10_026);
    if (method === 'GET') return entry(target);
    this.bans.delete(target);
    this.emit('GUILD_BAN_REMOVE', { guild_id: GUILD, user: user(target) });
    return null;
  }
}

class NotFound {
  constructor(readonly code: number) {}
}
