import type { AddressInfo } from 'node:net';
import type { ClientOptions } from 'discord.js';
import { WebSocketServer, type WebSocket } from 'ws';

type Json = Record<string, unknown>;

export interface RestCall {
  method: string;
  path: string;
  body: Json;
}

export const BOT_ID = '900000000000000001';
export const GUILD_ID = '100000000000000001';
export const OTHER_GUILD_ID = '100000000000000002';
export const TEXT_ID = '200000000000000001';
export const SECRET_ID = '200000000000000002';
export const VOICE_ID = '200000000000000003';
export const HIDDEN_ID = '200000000000000004';
export const MOD_ROLE = '300000000000000001';
export const BOT_ROLE = '300000000000000002';
export const OWNER_ID = '400000000000000001';
export const ALICE = '400000000000000002';
export const BOB = '400000000000000003';

const EPOCH = 1_420_070_400_000n;
let sequence = 0n;
/** An id that carries a time, like the ones Discord makes. */
export const snowflake = (at = Date.now()): string => String(((BigInt(at) - EPOCH) << 22n) + ++sequence);

export const user = (id: string, extra: Json = {}): Json => ({
  id,
  username: `user${id.slice(-1)}`,
  global_name: null,
  discriminator: '0',
  avatar: null,
  bot: id === BOT_ID,
  ...extra,
});

export const member = (id: string, extra: Json = {}): Json => ({
  user: user(id),
  roles: id === BOT_ID ? [BOT_ROLE] : [],
  joined_at: '2025-01-01T00:00:00.000Z',
  deaf: false,
  mute: false,
  flags: 0,
  nick: null,
  ...extra,
});

const role = (id: string, name: string, position: number, permissions: bigint): Json => ({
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
});

const channel = (id: string, name: string, type: number, extra: Json = {}): Json => ({
  id,
  guild_id: GUILD_ID,
  name,
  type,
  position: 0,
  parent_id: null,
  permission_overwrites: [],
  flags: 0,
  nsfw: false,
  last_message_id: null,
  ...extra,
});

/** Discord's gateway and REST API, as far as this bot uses them. discord.js itself runs unmodified. */
export class FakeDiscord {
  readonly calls: RestCall[] = [];
  readonly members = new Map([BOT_ID, OWNER_ID, ALICE, BOB].map((id) => [id, member(id)]));
  readonly channels = new Map<string, Json>([
    [TEXT_ID, channel(TEXT_ID, 'general', 0, { topic: 'Talk' })],
    [
      SECRET_ID,
      channel(SECRET_ID, 'staff', 0, {
        permission_overwrites: [
          { id: GUILD_ID, type: 0, allow: '0', deny: '1024' },
          { id: ALICE, type: 1, allow: '3072', deny: '0' },
        ],
      }),
    ],
    [VOICE_ID, channel(VOICE_ID, 'Lounge', 2, { bitrate: 64_000, user_limit: 0, rate_limit_per_user: 0 })],
    [
      HIDDEN_ID,
      channel(HIDDEN_ID, '___hidden___', 0, {
        flags: 1 << 17,
        permission_overwrites: [{ id: GUILD_ID, type: 0, allow: '0', deny: '1024' }],
      }),
    ],
  ]);
  voiceStates: Json[] = [];
  presences: Json[] = [];
  /** What the REST API returns as channel history. */
  history = new Map<string, Json[]>();
  resumable = true;

  private readonly server = new WebSocketServer({ port: 0 });
  private socket: WebSocket | undefined;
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
      rest: { makeRequest: (url, init) => Promise.resolve(this.respond(url, init)), retries: 0 },
    };
  }

  send(type: string, data: Json): void {
    this.socket?.send(JSON.stringify({ op: 0, t: type, s: ++this.seq, d: data }));
  }

  /** Drops the connection. The client reconnects and resumes, or starts over when that is not possible. */
  disconnect(resumable: boolean): void {
    this.resumable = resumable;
    this.socket?.close(4000);
  }

  async close(): Promise<void> {
    for (const socket of this.server.clients) socket.terminate();
    await new Promise((resolve) => this.server.close(resolve));
  }

  message(author: string, content: string, extra: Json = {}): Json {
    const id = snowflake();
    return {
      id,
      channel_id: TEXT_ID,
      guild_id: GUILD_ID,
      author: user(author),
      member: { ...this.members.get(author), user: undefined },
      content,
      timestamp: new Date().toISOString(),
      edited_timestamp: null,
      tts: false,
      mention_everyone: false,
      mentions: [],
      mention_roles: [],
      attachments: [],
      embeds: [],
      pinned: false,
      type: 0,
      ...extra,
    };
  }

  /** Uses a slash command and returns the interaction id. */
  command(
    userId: string,
    permissions: bigint,
    name: string,
    options: Json[] = [],
    resolved: Json = {},
  ): string {
    return this.interact(userId, permissions, 2, { id: snowflake(), name, type: 1, options, resolved });
  }

  press(userId: string, permissions: bigint, customId: string, message: Json): string {
    return this.interact(userId, permissions, 3, { custom_id: customId, component_type: 2 }, { message });
  }

  private interact(userId: string, permissions: bigint, type: number, data: Json, extra: Json = {}): string {
    const id = snowflake();
    this.send('INTERACTION_CREATE', {
      id,
      application_id: BOT_ID,
      type,
      token: `token-${id}`,
      version: 1,
      guild_id: GUILD_ID,
      channel_id: TEXT_ID,
      channel: this.channels.get(TEXT_ID),
      member: { ...this.members.get(userId), permissions: String(permissions) },
      app_permissions: String((1n << 53n) - 1n),
      locale: 'en-US',
      guild_locale: 'en-US',
      entitlements: [],
      authorizing_integration_owners: {},
      context: 0,
      attachment_size_limit: 20_971_520,
      data,
      ...extra,
    });
    return id;
  }

  /** Every embed sent in answer to an interaction, newest last. */
  replies(interactionId: string): Json[] {
    return this.calls
      .filter(({ path }) => path.includes(interactionId))
      .flatMap(({ body }) => ((body.data as Json | undefined)?.embeds ?? body.embeds ?? []) as Json[]);
  }

  private guild(id: string): Json {
    const own = id === GUILD_ID;
    return {
      id,
      name: own ? 'Home' : 'Elsewhere',
      owner_id: OWNER_ID,
      unavailable: false,
      large: false,
      member_count: this.members.size,
      members: [...this.members.values()],
      channels: own
        ? [...this.channels.values()]
        : [channel('200000000000000099', 'general', 0, { guild_id: id })],
      roles: [
        role(id, '@everyone', 0, 0x64_0000_0000n | 0x37_0cc0n),
        ...(own ? [role(MOD_ROLE, 'Mods', 1, 1n << 13n), role(BOT_ROLE, 'Bot', 5, 8n)] : []),
      ],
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
      mfa_level: 0,
    };
  }

  private receive({ op, d }: { op: number; d: Json }): void {
    if (op === 1) this.socket?.send(JSON.stringify({ op: 11 }));
    else if (op === 2) {
      this.seq = 0;
      this.send('READY', {
        v: 10,
        user: user(BOT_ID),
        guilds: [GUILD_ID, OTHER_GUILD_ID].map((id) => ({ id, unavailable: true })),
        session_id: 'session',
        resume_gateway_url: this.url,
        application: { id: BOT_ID, flags: 0 },
      });
      this.send('GUILD_CREATE', this.guild(GUILD_ID));
      this.send('GUILD_CREATE', this.guild(OTHER_GUILD_ID));
    } else if (op === 6) {
      if (this.resumable) this.send('RESUMED', {});
      else this.socket?.send(JSON.stringify({ op: 9, d: false }));
    } else if (op === 8) {
      this.send('GUILD_MEMBERS_CHUNK', {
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

  private respond(url: string, init: { method?: string; body?: unknown }): Response {
    const { pathname } = new URL(url);
    const path = pathname.replace(/^\/api\/v\d+/, '');
    const method = init.method ?? 'GET';
    // Messages with files are sent as a form, with the message itself in one field.
    const text = init.body instanceof FormData ? init.body.get('payload_json') : init.body;
    const body = typeof text === 'string' ? (JSON.parse(text) as Json) : {};
    this.calls.push({ method, path, body });
    const result = this.route(method, path, body);
    return result === null
      ? new Response(null, { status: 204 })
      : new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
  }

  private route(method: string, path: string, body: Json): unknown {
    const [, scope = '', id = '', kind = '', target = ''] = path.split('/');
    if (path === '/gateway/bot') {
      return {
        url: this.url,
        shards: 1,
        session_start_limit: { total: 1000, remaining: 1000, reset_after: 0, max_concurrency: 1 },
      };
    }
    if (scope === 'interactions') return null;
    if (scope === 'webhooks') return this.message(BOT_ID, '', { flags: 64 });
    if (scope === 'users') return path === '/users/@me/channels' ? { id: snowflake(), type: 1 } : user(id);
    if (scope === 'channels') {
      if (kind === '' && method === 'PATCH') {
        const updated = { ...this.channels.get(id), ...body };
        this.channels.set(id, updated);
        this.send('CHANNEL_UPDATE', updated);
        return updated;
      }
      if (kind === '') return this.channels.get(id);
      if (method === 'GET') return this.history.get(id) ?? [];
      return method === 'POST' && target === '' ? this.message(BOT_ID, '', { channel_id: id }) : null;
    }
    if (scope === 'guilds') {
      if (kind === 'threads') return { threads: [], members: [] };
      if (kind === 'members') return { ...this.members.get(target), ...body };
      if (kind === 'channels') {
        const created = channel(snowflake(), String(body.name), Number(body.type), body);
        this.channels.set(created.id as string, created);
        this.send('CHANNEL_CREATE', created);
        return created;
      }
    }
    return null;
  }
}
