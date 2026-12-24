import { beforeEach, describe, expect, it } from 'vitest';
import type { ActivityWrite, SessionRow } from '../../src/features/analytics/activity-buffer.js';
import { SessionTracker, type VoiceSnapshot } from '../../src/features/analytics/session-tracker.js';

const voice = (channelId: string, extra: Partial<VoiceSnapshot> = {}): VoiceSnapshot => ({
  channelId,
  streaming: false,
  camera: false,
  muted: false,
  deafened: false,
  ...extra,
});

describe('SessionTracker', () => {
  let now: number;
  let writes: ActivityWrite[];
  let allowed: boolean;
  let tracker: SessionTracker;

  beforeEach(() => {
    now = Date.parse('2026-05-01T12:00:00Z');
    writes = [];
    allowed = true;
    tracker = new SessionTracker(
      { add: (...items) => void writes.push(...items) },
      () => 'UTC',
      () => allowed,
      () => now,
    );
  });

  const pass = (seconds: number) => (now += seconds * 1000);
  const total = (field: 'voiceSeconds' | 'streamSeconds' | 'onlineSeconds') =>
    writes.reduce((sum, write) => sum + (write.kind === 'user' ? (write[field] ?? 0) : 0), 0);
  const playtime = (game: string) =>
    writes.reduce(
      (sum, write) => sum + (write.kind === 'game' && write.game === game ? write.seconds : 0),
      0,
    );
  const sessions = () => {
    const latest = new Map<string, SessionRow>();
    for (const write of writes) if (write.kind === 'session') latest.set(write.id, write);
    return [...latest.values()];
  };

  it('counts a call once, however many checkpoints there are', () => {
    tracker.syncVoice('g', 'u', voice('c'));
    for (let i = 0; i < 5; i++) {
      pass(60);
      tracker.checkpoint();
    }
    pass(30);
    tracker.syncVoice('g', 'u', null);
    expect(total('voiceSeconds')).toBe(330);
    expect(sessions()).toMatchObject([{ endReason: 'OBSERVED', startObserved: true }]);
  });

  it('ignores duplicate events', () => {
    tracker.syncVoice('g', 'u', voice('c'));
    pass(10);
    tracker.syncVoice('g', 'u', voice('c'));
    pass(10);
    tracker.syncVoice('g', 'u', null);
    tracker.syncVoice('g', 'u', null);
    expect(total('voiceSeconds')).toBe(20);
    expect(sessions()).toHaveLength(1);
  });

  it('starts a new session when someone moves', () => {
    tracker.syncVoice('g', 'u', voice('a'));
    pass(10);
    tracker.syncVoice('g', 'u', voice('b'));
    pass(5);
    tracker.syncVoice('g', 'u', null);
    expect(sessions().map(({ subject }) => subject)).toEqual(['a', 'b']);
    expect(total('voiceSeconds')).toBe(15);
  });

  it('credits streaming only while it is on', () => {
    tracker.syncVoice('g', 'u', voice('c'));
    pass(10);
    tracker.syncVoice('g', 'u', voice('c', { streaming: true }));
    pass(20);
    tracker.syncVoice('g', 'u', voice('c'));
    pass(30);
    tracker.syncVoice('g', 'u', null);
    expect(total('voiceSeconds')).toBe(60);
    expect(total('streamSeconds')).toBe(20);
  });

  it('keeps time already credited when the process dies, and adds nothing for the time after', () => {
    tracker.syncVoice('g', 'u', voice('c'));
    pass(60);
    tracker.checkpoint();
    // The process dies 40 seconds later without another checkpoint.
    expect(total('voiceSeconds')).toBe(60);
    expect(sessions()[0]).toMatchObject({ endedAt: null, observedUntil: '2026-05-01T12:01:00.000Z' });
  });

  it('does not credit time while the connection is down', () => {
    tracker.syncVoice('g', 'u', voice('c'));
    pass(10);
    tracker.pause();
    pass(100);
    tracker.checkpoint();
    tracker.resume();
    pass(5);
    tracker.syncVoice('g', 'u', null);
    expect(total('voiceSeconds')).toBe(15);
  });

  it('treats a frozen process as a gap', () => {
    tracker.syncVoice('g', 'u', voice('c'));
    pass(60);
    expect(tracker.checkpoint()).toBe(true);
    pass(8 * 3600);
    expect(tracker.checkpoint()).toBe(false);
    expect(total('voiceSeconds')).toBe(60);
    expect(sessions()).toMatchObject([{ endReason: 'INTERRUPTED' }]);
  });

  it('tracks several games at once and stops at offline', () => {
    tracker.syncPresence('g', 'u', { status: 'online', games: ['Chess', 'Go'] });
    pass(10);
    tracker.syncPresence('g', 'u', { status: 'idle', games: ['Chess'] });
    pass(10);
    tracker.syncPresence('g', 'u', { status: null, games: ['Chess'] });
    pass(10);
    tracker.checkpoint();
    expect(playtime('Chess')).toBe(20);
    expect(playtime('Go')).toBe(10);
    expect(total('onlineSeconds')).toBe(20);
    expect(tracker.openCount).toBe(0);
  });

  it('keeps servers apart', () => {
    tracker.syncVoice('one', 'u', voice('c'));
    tracker.syncVoice('two', 'u', voice('c'));
    tracker.endMember('one', 'u');
    expect(tracker.openCount).toBe(1);
  });

  it('stops without crediting more once tracking is not allowed', () => {
    tracker.syncVoice('g', 'u', voice('c'));
    pass(60);
    allowed = false;
    tracker.checkpoint();
    expect(total('voiceSeconds')).toBe(0);
    expect(tracker.openCount).toBe(0);
  });
});
