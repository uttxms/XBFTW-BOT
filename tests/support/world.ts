import { afterEach, beforeEach, vi } from 'vitest';
import { App } from '../../src/app.js';
import { loadEnv } from '../../src/config/env.js';
import { createClient } from '../../src/core/client.js';
import type { Database } from '../../src/core/database.js';
import { createLogger } from '../../src/core/logger.js';
import { CommandRegistry } from '../../src/core/registry.js';
import { emptyDatabase, TEST_DATABASE_URL } from './database.js';
import {
  BOT,
  FakeDiscord,
  GENERAL,
  GUILD,
  OWNER,
  user,
  type Exchange,
  type Json,
  type Post,
} from './fake-discord.js';

type Schema = {
  name: string;
  type: number;
  required?: boolean;
  options?: Schema[];
  choices?: Array<{ name: string; value: unknown }>;
};
type Values = Record<string, string | number | boolean>;

const schemas = (await CommandRegistry.load()).toJSON() as unknown as Schema[];

/** Everything a test needs: the real bot, a database, Discord, a clock, and people who use the bot. */
export class World {
  readonly discord = new FakeDiscord();
  private lastUse = new Map<string, number>();
  app!: App;

  constructor(readonly db: Database) {}

  get ctx() {
    return this.app.ctx;
  }

  /** `extra` adds environment variables, for example those of connected services. */
  async start(extra: Record<string, string> = {}): Promise<void> {
    const env = loadEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: process.env.TEST_LOG_LEVEL ?? 'fatal',
      DISCORD_TOKEN: `${Buffer.from(BOT).toString('base64')}.fake.token`,
      DISCORD_CLIENT_ID: BOT,
      AUTHORIZED_GUILD_IDS: GUILD,
      OWNER_IDS: OWNER,
      DATABASE_URL: TEST_DATABASE_URL,
      ...extra,
    });
    const client = createClient(this.discord.clientOptions);
    this.app = await App.create({
      env,
      logger: createLogger(env),
      db: this.db,
      client,
      requestShutdown: () => undefined,
    });
    await this.app.prepare();
    await client.login(env.token);
    const present = this.discord.members.size;
    await until(
      async () => (await this.db.member.count({ where: { guildId: GUILD, leftAt: null } })) >= present,
    );
    await this.settle();
  }

  /** Lets time pass. Only the calendar moves, so nothing has to wait. */
  pass(ms: number): void {
    vi.setSystemTime(Date.now() + ms);
  }

  /** Lets time pass until the clock shows this UTC time, today or tomorrow. */
  passUntil(time: string): void {
    const target = new Date(`${new Date().toISOString().slice(0, 10)}T${time}:00Z`).getTime();
    vi.setSystemTime(target > Date.now() ? target : target + 86_400_000);
    // The bot notices such a jump at its next checkpoint. Do that now, before the test opens any sessions.
    this.ctx.observation.checkpoint();
  }

  /** Lets time pass with the bot running, so it keeps credits for calls and games up to date. */
  watch(minutes: number): void {
    for (let left = minutes; left > 0; left -= 4) {
      this.pass(Math.min(left, 4) * 60_000);
      this.ctx.observation.checkpoint();
    }
  }

  /** Ends the process the hard way: nothing is written or closed. */
  async crash(): Promise<void> {
    await this.settle();
    await this.ctx.observation.beat();
    await this.ctx.client.destroy();
  }

  /** Waits until everything that happened so far is handled and in the database. */
  async settle(): Promise<void> {
    await sleep(40);
    await this.ctx.pipeline.settle();
    await this.ctx.publisher.flush();
    for (const buffer of this.ctx.buffers) await buffer.flush();
  }

  as(userId: string): Person {
    return new Person(this, userId);
  }

  /** Repeating a command at once would run into its cooldown, so people here wait first. */
  waitForCooldown(userId: string, command: string): void {
    const key = `${userId}:${command}`;
    const last = this.lastUse.get(key);
    if (last !== undefined && Date.now() - last < 30_000) this.pass(30_000);
    this.lastUse.set(key, Date.now());
  }
}

/** Someone in Discord who uses the bot the way its interface allows. */
export class Person {
  constructor(
    private readonly world: World,
    readonly id: string,
  ) {}

  /** Uses a slash command, for example `run('case edit', { number: 1, reason: 'Typo' })`. */
  async run(
    command: string,
    values: Values = {},
    { channel = GENERAL, impatient = false } = {},
  ): Promise<Reply> {
    if (!impatient) this.world.waitForCooldown(this.id, command.split(' ')[0]!);
    return this.answer(
      this.world.discord.interact(this.id, 2, this.payload(command, values), { channelId: channel }),
    );
  }

  /** Types into an option that offers suggestions. */
  async suggestions(command: string, option: string, typed: string): Promise<string[]> {
    const data = this.payload(command, { [option]: typed }, option);
    const exchange = this.world.discord.interact(this.id, 4, data);
    return (await until(() => exchange.choices)).map(({ name }) => String(name));
  }

  /** Uses an entry of the right-click menu on a message or a person. */
  async menu(name: string, target: Post | string): Promise<Reply> {
    const onPerson = typeof target === 'string';
    const id = onPerson ? target : target.id;
    return this.answer(
      this.world.discord.interact(this.id, 2, {
        id: '1',
        name,
        type: onPerson ? 2 : 3,
        target_id: id,
        resolved: onPerson ? this.resolve([{ type: 6, value: id }]) : { messages: { [id]: target } },
      }),
    );
  }

  /** Presses a button, or picks from a menu, on any message. */
  async use(post: Post, label: string, picked?: string[]): Promise<Reply> {
    const parts = componentsOf(post);
    const part = parts.find((entry) => (picked ? entry.type === 3 : entry.label === label));
    if (!part)
      throw new Error(
        `There is no "${label}". The message offers: ${parts.map((entry) => (entry.label as string | undefined) ?? 'a menu').join(', ')}`,
      );
    if (part.disabled) throw new Error(`"${label}" is disabled`);
    const before = JSON.stringify(post);
    const exchange = this.world.discord.interact(
      this.id,
      3,
      { custom_id: part.custom_id, component_type: part.type, ...(picked && { values: picked }) },
      { message: post },
    );
    // A press can change the message it is on, answer with a new one, or open a form.
    await until(
      () =>
        exchange.modal ??
        (exchange.post === post
          ? JSON.stringify(post) !== before && done(post)
          : exchange.post && !exchange.waiting),
    );
    return new Reply(this.world, this, exchange);
  }

  async submit(modal: Json, fields: Record<string, string>): Promise<Reply> {
    const offered = (modal.components as Json[]).map((row) => (row.component as Json).custom_id as string);
    const unknown = Object.keys(fields).filter((name) => !offered.includes(name));
    if (unknown.length > 0) throw new Error(`The form has no field ${unknown.join(', ')}`);
    return this.answer(
      this.world.discord.interact(this.id, 5, {
        custom_id: modal.custom_id,
        components: offered.map((name) => ({
          type: 18,
          component: { type: 4, custom_id: name, value: fields[name] ?? '' },
        })),
      }),
    );
  }

  private async answer(exchange: Exchange): Promise<Reply> {
    await until(() => exchange.modal ?? (exchange.post && !exchange.waiting && done(exchange.post)));
    return new Reply(this.world, this, exchange);
  }

  /** Builds what Discord would send, and refuses what Discord would not let someone enter. */
  private payload(command: string, values: Values, focused?: string): Json {
    const [name, ...path] = command.split(' ');
    let schema = schemas.find((entry) => entry.name === name);
    const parents: Schema[] = [];
    for (const step of path) {
      parents.push(schema!);
      schema = schema?.options?.find((entry) => entry.name === step);
    }
    if (!schema) throw new Error(`There is no /${command}`);
    const offered = schema.options ?? [];
    for (const key of Object.keys(values)) {
      if (!offered.some((option) => option.name === key)) throw new Error(`/${command} has no option ${key}`);
    }
    const options = offered.flatMap((option) => {
      const value = values[option.name];
      if (value === undefined) {
        if (option.required && !focused) throw new Error(`/${command} needs ${option.name}`);
        return [];
      }
      if (option.choices && !option.choices.some((choice) => choice.value === value)) {
        throw new Error(`${String(value)} is not a choice for ${option.name}`);
      }
      return [
        { name: option.name, type: option.type, value, ...(option.name === focused && { focused: true }) },
      ];
    });
    const nested = path.reduceRight<Json[]>(
      (inner, step) => [{ name: step, type: 1, options: inner }],
      options,
    );
    return { id: '1', name, type: 1, options: nested, resolved: this.resolve(options) };
  }

  private resolve(options: Array<{ type: number; value: unknown }>): Json {
    const { members, channels, roles } = this.world.discord;
    const ids = (type: number) =>
      options.filter((option) => option.type === type).map(({ value }) => String(value));
    const pick = <T>(keys: string[], read: (id: string) => T | undefined) =>
      Object.fromEntries(keys.flatMap((id) => (read(id) ? [[id, read(id)]] : [])));
    return {
      users: pick(ids(6), user),
      members: pick(
        ids(6),
        (id) =>
          members.get(id) && {
            ...members.get(id),
            user: undefined,
            permissions: String(this.world.discord.permissionsOf(id)),
          },
      ),
      channels: pick(ids(7), (id) => channels.get(id) && { ...channels.get(id), permissions: '0' }),
      roles: pick(ids(8), (id) => roles.get(id)),
    };
  }
}

/** The bot's answer, as someone reads it. */
export class Reply {
  constructor(
    private readonly world: World,
    private readonly person: Person,
    private readonly exchange: Exchange,
  ) {}

  /** All visible text: titles, descriptions, fields and footers. */
  get text(): string {
    return textOf(this.post);
  }

  get post(): Post {
    if (!this.exchange.post) throw new Error('The bot opened a form instead of answering');
    return this.exchange.post;
  }

  get files(): Record<string, string> {
    return this.post.files;
  }

  /** Whether only the person who asked can see it. */
  get isPrivate(): boolean {
    return this.exchange.ephemeral;
  }

  get form(): Json {
    if (!this.exchange.modal) throw new Error('The bot did not open a form');
    return this.exchange.modal;
  }

  press(label: string, by = this.person.id): Promise<Reply> {
    return this.world.as(by).use(this.post, label);
  }

  pick(...values: string[]): Promise<Reply> {
    return this.person.use(this.post, 'the menu', values);
  }

  fill(fields: Record<string, string>): Promise<Reply> {
    return this.person.submit(this.form, fields);
  }
}

export function textOf(post: Json): string {
  return ((post.embeds ?? []) as Json[])
    .flatMap((embed) => [
      embed.title,
      embed.description,
      ...((embed.fields ?? []) as Json[]).flatMap(({ name, value }) => [name, value]),
      (embed.footer as Json | undefined)?.text,
    ])
    .concat(post.content)
    .filter(Boolean)
    .join('\n');
}

const componentsOf = (post: Post): Json[] =>
  post.components.flatMap((row) => (row.components ?? []) as Json[]);

/** After a confirmation the bot first says that it is working on it. */
const done = (post: Post): boolean => post.embeds.length > 0 && post.embeds[0]?.title !== 'Working on it';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until<T>(check: () => Promise<T> | T, timeoutMs = 8_000): Promise<NonNullable<T>> {
  const started = performance.now();
  for (;;) {
    const result = await check();
    if (result) return result;
    if (performance.now() - started > timeoutMs)
      throw new Error(`Timed out waiting for: ${check.toString()}`);
    await sleep(5);
  }
}

/** Gives every test in a file an empty database and its own Discord. `start` connects the bot. */
export function useWorld({ start = true } = {}): World {
  const proxy = {} as { current: World };
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date() });
    proxy.current = new World(await emptyDatabase());
    if (start) await proxy.current.start();
  });
  afterEach(async () => {
    vi.useRealTimers();
    await proxy.current.app?.stop();
    await proxy.current.discord.close();
    await proxy.current.db.$disconnect();
  });
  return new Proxy({} as World, {
    get: (_target, key) => {
      const value: unknown = Reflect.get(proxy.current, key, proxy.current);
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(proxy.current)
        : value;
    },
  });
}
