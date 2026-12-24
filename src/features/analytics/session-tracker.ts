import { randomUUID } from 'node:crypto';
import { splitByDay } from '../../core/time.js';
import type { SessionEnd, SessionKind } from '../../generated/prisma/enums.js';
import type { ActivityWrite, SessionRow } from './activity-buffer.js';

export interface VoiceSnapshot {
  channelId: string;
  streaming: boolean;
  camera: boolean;
  muted: boolean;
  deafened: boolean;
}

export interface PresenceSnapshot {
  /** Null when offline. */
  status: string | null;
  games: string[];
}

interface OpenSession {
  id: string;
  guildId: string;
  userId: string;
  kind: SessionKind;
  subject: string;
  startedAt: number;
  startObserved: boolean;
  /** Time up to here has been added to the totals. */
  creditedUntil: number;
  voice: VoiceSnapshot | undefined;
  streamSeconds: number;
  cameraSeconds: number;
  mutedSeconds: number;
  deafenedSeconds: number;
}

/** A checkpoint this late means the process was frozen, so nobody was watching in between. */
const STALL_MS = 5 * 60_000;

/**
 * Turns voice and presence states into sessions, and credits only time the bot observed.
 *
 * Callers pass the current state and the tracker works out what changed, so duplicate or out-of-order
 * events are harmless. While the gateway is paused no time is credited, because the state is unknown.
 */
export class SessionTracker {
  private readonly open = new Map<string, OpenSession>();
  private pausedAt: number | null = null;
  private lastCheckpoint: number;

  constructor(
    private readonly sink: { add(...items: ActivityWrite[]): void },
    private readonly timezoneOf: (guildId: string) => string,
    /** False once a category was turned off or the member opted out. */
    private readonly mayTrack: (guildId: string, userId: string, kind: SessionKind) => boolean,
    private readonly clock: () => number = Date.now,
  ) {
    this.lastCheckpoint = clock();
  }

  get isPaused(): boolean {
    return this.pausedAt !== null;
  }

  get openCount(): number {
    return this.open.size;
  }

  syncVoice(guildId: string, userId: string, state: VoiceSnapshot | null, startObserved = true): void {
    this.sync(guildId, userId, 'VOICE', state ? [state.channelId] : [], startObserved, state ?? undefined);
  }

  syncPresence(guildId: string, userId: string, state: PresenceSnapshot, startObserved = true): void {
    this.sync(guildId, userId, 'ONLINE', state.status ? [state.status] : [], startObserved);
    this.sync(guildId, userId, 'GAME', state.status ? state.games : [], startObserved);
  }

  /** Ends everything a member has open, because they left the server. */
  endMember(guildId: string, userId: string): void {
    this.endWhere('OBSERVED', (session) => session.guildId === guildId && session.userId === userId);
  }

  /** Forgets a member without writing, so that deleted data does not come back at the next checkpoint. */
  forget(guildId: string, userId?: string): void {
    for (const [key, session] of this.open) {
      if (session.guildId === guildId && (!userId || session.userId === userId)) this.open.delete(key);
    }
  }

  /** Credits the time since the last checkpoint. Returns false when the process turned out to have stalled. */
  checkpoint(): boolean {
    const now = this.clock();
    if (this.pausedAt === null && now - this.lastCheckpoint > STALL_MS) {
      this.interrupt(undefined, this.lastCheckpoint);
      this.lastCheckpoint = now;
      return false;
    }
    this.lastCheckpoint = now;
    for (const [key, session] of this.open) {
      if (!this.mayTrack(session.guildId, session.userId, session.kind)) {
        this.save(session, 'INTERRUPTED');
        this.open.delete(key);
      } else if (this.credit(session)) {
        this.save(session, null);
      }
    }
    return true;
  }

  /** The gateway connection dropped. */
  pause(): number {
    if (this.pausedAt === null) {
      for (const session of this.open.values()) if (this.credit(session)) this.save(session, null);
      this.pausedAt = this.clock();
    }
    return this.pausedAt;
  }

  /** The gateway resumed and replayed what was missed. Time while it was down is not credited. */
  resume(): void {
    if (this.pausedAt === null) return;
    this.pausedAt = null;
    const now = this.clock();
    this.lastCheckpoint = now;
    for (const session of this.open.values()) session.creditedUntil = now;
  }

  /** Observation ended without seeing how the sessions ended. */
  interrupt(guildId?: string, at = this.now()): void {
    for (const [key, session] of this.open) {
      if (guildId && session.guildId !== guildId) continue;
      this.credit(session, at);
      this.save(session, 'INTERRUPTED');
      this.open.delete(key);
    }
  }

  private now(): number {
    return this.pausedAt ?? this.clock();
  }

  private sync(
    guildId: string,
    userId: string,
    kind: SessionKind,
    subjects: string[],
    startObserved: boolean,
    voice?: VoiceSnapshot,
  ): void {
    const prefix = `${guildId}:${userId}:${kind}:`;
    const wanted = new Set(subjects.map((subject) => prefix + subject));
    this.endWhere('OBSERVED', (_, key) => key.startsWith(prefix) && !wanted.has(key));

    for (const subject of new Set(subjects)) {
      const current = this.open.get(prefix + subject);
      if (current) {
        // Credit the time so far under the old mute, stream and camera state before changing it.
        if (voice && this.credit(current)) this.save(current, null);
        current.voice = voice;
        continue;
      }
      const now = this.now();
      const session: OpenSession = {
        id: randomUUID(),
        guildId,
        userId,
        kind,
        subject,
        startedAt: now,
        startObserved,
        creditedUntil: now,
        voice,
        streamSeconds: 0,
        cameraSeconds: 0,
        mutedSeconds: 0,
        deafenedSeconds: 0,
      };
      this.open.set(prefix + subject, session);
      this.save(session, null);
    }
  }

  private endWhere(reason: SessionEnd, matches: (session: OpenSession, key: string) => boolean): void {
    for (const [key, session] of this.open) {
      if (!matches(session, key)) continue;
      this.credit(session);
      this.save(session, reason);
      this.open.delete(key);
    }
  }

  /** Adds whole seconds to the daily totals and keeps the remainder for next time. */
  private credit(session: OpenSession, until = this.now()): boolean {
    const days = splitByDay(session.creditedUntil, until, this.timezoneOf(session.guildId));
    const total = days.reduce((sum, { seconds }) => sum + seconds, 0);
    if (total <= 0) return false;
    session.creditedUntil += total * 1000;

    const { guildId, userId, subject, voice } = session;
    if (voice?.streaming) session.streamSeconds += total;
    if (voice?.camera) session.cameraSeconds += total;
    if (voice?.muted) session.mutedSeconds += total;
    if (voice?.deafened) session.deafenedSeconds += total;

    for (const { day, seconds } of days) {
      if (session.kind === 'GAME') {
        this.sink.add({ kind: 'game', guildId, userId, day, game: subject, seconds });
      } else if (session.kind === 'ONLINE') {
        this.sink.add({ kind: 'user', guildId, userId, day, onlineSeconds: seconds });
      } else {
        this.sink.add(
          {
            kind: 'user',
            guildId,
            userId,
            day,
            voiceSeconds: seconds,
            streamSeconds: voice?.streaming ? seconds : 0,
            cameraSeconds: voice?.camera ? seconds : 0,
          },
          { kind: 'channel', guildId, channelId: subject, day, voiceSeconds: seconds },
        );
      }
    }
    return true;
  }

  private save(session: OpenSession, end: SessionEnd | null): void {
    const observedUntil = new Date(session.creditedUntil).toISOString();
    const row: SessionRow = {
      kind: 'session',
      id: session.id,
      guildId: session.guildId,
      userId: session.userId,
      sessionKind: session.kind,
      subject: session.subject,
      startedAt: new Date(session.startedAt).toISOString(),
      startObserved: session.startObserved,
      observedUntil,
      endedAt: end ? observedUntil : null,
      endReason: end,
      streamSeconds: session.streamSeconds,
      cameraSeconds: session.cameraSeconds,
      mutedSeconds: session.mutedSeconds,
      deafenedSeconds: session.deafenedSeconds,
    };
    this.sink.add(row);
  }
}
