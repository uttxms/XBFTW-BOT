import { setTimeout as sleep } from 'node:timers/promises';
import { request, type Dispatcher } from 'undici';
import type { z } from 'zod';
import { UserError } from '../../core/errors.js';
import type { Logger } from '../../core/logger.js';

export type IntegrationFailure =
  'timeout' | 'network' | 'rate-limited' | 'rejected' | 'server' | 'invalid-response';

/** The one error type every integration throws. */
export class IntegrationError extends Error {
  constructor(
    readonly service: string,
    readonly kind: IntegrationFailure,
    readonly status?: number,
    options?: ErrorOptions,
  ) {
    super(`${service}: ${kind}${status ? ` (HTTP ${status})` : ''}`, options);
  }
}

/** Turns an outage into an answer people understand. Wrong keys and changed APIs stay errors for the owner. */
export async function ask<T>(service: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof IntegrationError && error.kind !== 'rejected' && error.kind !== 'invalid-response') {
      throw new UserError(`${service} is not answering right now. Try again in a minute.`);
    }
    throw error;
  }
}

export interface HttpClientOptions {
  service: string;
  baseUrl: string;
  /** Added to every request, for keys that go in a header. */
  headers?: Record<string, string>;
  /** Added to every request, for keys that go in the URL. */
  query?: Record<string, string>;
  timeoutMs?: number;
  /** Tries in total, including the first. */
  attempts?: number;
  logger: Logger;
  /** Replaces the network in tests. */
  dispatcher?: Dispatcher;
  /** Shortens waiting in tests. */
  baseDelayMs?: number;
}

/** Longer waits than this are not worth holding a command open for. */
const MAX_WAIT_MS = 10_000;

interface RequestOptions {
  query?: Record<string, string | number>;
  /** Sent as JSON. */
  body?: unknown;
  /** Added to this request only. They win over the headers of the client. */
  headers?: Record<string, string>;
}

/** Requests with timeouts, retries, rate limit handling and validated responses. */
export class HttpClient {
  /** Set by a 429. Until then, requests fail at once instead of making the limit worse. */
  private blockedUntil = 0;

  constructor(private readonly options: HttpClientOptions) {}

  get<T>(path: string, query: Record<string, string | number>, schema: z.ZodType<T>): Promise<T> {
    return this.send('GET', path, { query }, schema);
  }

  /** Is retried like a GET, so use it only where sending twice does no harm. An empty answer is null. */
  post<T>(path: string, options: RequestOptions, schema: z.ZodType<T>): Promise<T> {
    return this.send('POST', path, options, schema);
  }

  private async send<T>(
    method: 'GET' | 'POST',
    path: string,
    options: RequestOptions,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const { service, logger } = this.options;
    const attempts = this.options.attempts ?? 3;
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.attempt(method, path, options, schema);
      } catch (error) {
        const failure =
          error instanceof IntegrationError
            ? error
            : new IntegrationError(service, isTimeout(error) ? 'timeout' : 'network', undefined, {
                cause: error,
              });
        const wait =
          failure.kind === 'rate-limited'
            ? this.blockedUntil - Date.now()
            : (this.options.baseDelayMs ?? 300) * 2 ** (attempt - 1) * (1 + Math.random() * 0.3);
        const permanent = failure.kind === 'rejected' || failure.kind === 'invalid-response';
        if (permanent || attempt >= attempts || wait > MAX_WAIT_MS) throw failure;
        logger.debug({ service, attempt, kind: failure.kind, wait }, 'Retrying a request');
        await sleep(Math.max(0, wait));
      }
    }
  }

  private async attempt<T>(
    method: 'GET' | 'POST',
    path: string,
    { query, body: payload, headers: extraHeaders }: RequestOptions,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const { service, baseUrl, headers, timeoutMs = 5_000, dispatcher } = this.options;
    if (this.blockedUntil > Date.now()) throw new IntegrationError(service, 'rate-limited', 429);

    // Self-hosted services can live below a path, which `new URL(path, baseUrl)` would drop.
    const url = new URL(baseUrl.replace(/\/+$/, '') + path);
    for (const [name, value] of Object.entries({ ...query, ...this.options.query })) {
      url.searchParams.set(name, String(value));
    }
    const response = await request(url, {
      method,
      headers: {
        accept: 'application/json',
        'user-agent': 'discord-bot',
        ...(payload !== undefined && { 'content-type': 'application/json' }),
        ...headers,
        ...extraHeaders,
      },
      ...(payload !== undefined && { body: JSON.stringify(payload) }),
      signal: AbortSignal.timeout(timeoutMs),
      ...(dispatcher && { dispatcher }),
    });
    const { statusCode } = response;
    if (statusCode < 200 || statusCode > 299) {
      await response.body.dump();
      if (statusCode === 429) {
        this.blockedUntil = Date.now() + retryAfterMs(response.headers['retry-after']);
        throw new IntegrationError(service, 'rate-limited', statusCode);
      }
      throw new IntegrationError(service, statusCode >= 500 ? 'server' : 'rejected', statusCode);
    }
    const text = await response.body.text();
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : null;
    } catch (cause) {
      throw new IntegrationError(service, 'invalid-response', statusCode, { cause });
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new IntegrationError(service, 'invalid-response', statusCode, { cause: parsed.error });
    }
    return parsed.data;
  }
}

/** Retry-After holds either seconds or a date. */
export function retryAfterMs(header: string | string[] | undefined, now = Date.now()): number {
  const value = Array.isArray(header) ? header[0] : header;
  if (!value) return 1_000;
  const seconds = Number(value);
  const wait = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
  return Number.isFinite(wait) ? Math.max(0, wait) : 1_000;
}

const isTimeout = (error: unknown): boolean =>
  error instanceof Error && /Timeout/i.test(`${error.name} ${(error as { code?: string }).code ?? ''}`);
