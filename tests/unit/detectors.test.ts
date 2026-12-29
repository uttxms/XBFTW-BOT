import { describe, expect, it } from 'vitest';
import { defaultSettings } from '../../src/config/settings.js';
import { RaidDetector, SpamDetector, suspicionsAbout } from '../../src/features/moderation/detectors.js';

const { antiSpam, antiRaid } = defaultSettings().moderation;
let id = 0;
const message = (content: string, mentions = 0, sender = 'u') => ({
  id: String(id++),
  channelId: 'c',
  sender,
  content,
  mentions,
});

describe('spam', () => {
  it('catches a flood once, takes its tail along, and then starts afresh', () => {
    const detector = new SpamDetector();
    const results = Array.from({ length: 8 }, (_, i) =>
      detector.inspect(message(`text ${i}`), antiSpam, i * 100),
    );
    expect(results.slice(0, 6)).toEqual(Array(6).fill(null));
    expect(results[6]?.messages).toHaveLength(7);
    expect(results[7]).toMatchObject({ first: false, messages: [{}] });
    expect(detector.inspect(message('calm again'), antiSpam, 600 + antiSpam.windowSeconds * 1000)).toBeNull();
  });

  it('allows the same number of messages at a normal pace', () => {
    const detector = new SpamDetector();
    for (let i = 0; i < 30; i++)
      expect(detector.inspect(message(`text ${i}`), antiSpam, i * 2_000)).toBeNull();
  });

  it('catches repeats despite case and spacing', () => {
    const detector = new SpamDetector();
    const texts = ['Buy now', 'buy  NOW', ' buy now ', 'BUY now'];
    expect(texts.map((text, i) => detector.inspect(message(text), antiSpam, i))[3]?.reason).toMatch(
      /4 times/,
    );
  });

  it('does not count empty texts as repeats, because those are images', () => {
    const detector = new SpamDetector();
    for (let i = 0; i < 5; i++) expect(detector.inspect(message(''), antiSpam, i)).toBeNull();
  });

  it('catches mass mentions, and invites only when asked to', () => {
    const detector = new SpamDetector();
    expect(detector.inspect(message('hi', 8), antiSpam)).not.toBeNull();
    expect(detector.inspect(message('discord.gg/abc'), antiSpam)).toBeNull();
    expect(detector.inspect(message('discord.gg/abc'), { ...antiSpam, blockInvites: true })).not.toBeNull();
  });
});

it('reports a raid once', () => {
  const detector = new RaidDetector();
  const alerts = Array.from({ length: 15 }, (_, i) => detector.record('g', `u${i}`, antiRaid, i * 1000));
  expect(alerts.filter(Boolean)).toHaveLength(1);
  expect(alerts[9]).toHaveLength(10);
});

it('explains why a join is suspicious', () => {
  const now = Date.parse('2026-06-10T00:00:00Z');
  const person = { accountCreatedAt: now - 86_400_000, hasAvatar: false, username: 'sam', previousCases: 0 };
  expect(suspicionsAbout(person, 7, now)).toHaveLength(2);
  expect(suspicionsAbout({ ...person, accountCreatedAt: 0 }, 7, now)).toEqual([]);
  expect(suspicionsAbout({ ...person, accountCreatedAt: 0, previousCases: 2 }, 7, now)).toHaveLength(1);
});
