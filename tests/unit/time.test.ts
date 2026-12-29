import { describe, expect, it } from 'vitest';
import { dayKey, formatDuration, parseDuration, splitByDay, startOfDay } from '../../src/core/time.js';

const at = (iso: string) => Date.parse(iso);

describe('calendar days', () => {
  it('uses the time zone of the server', () => {
    expect(dayKey(at('2026-03-01T03:00:00Z'), 'UTC')).toBe('2026-03-01');
    expect(dayKey(at('2026-03-01T03:00:00Z'), 'America/Toronto')).toBe('2026-02-28');
  });

  it('finds midnight across clock changes', () => {
    expect(startOfDay('2026-03-08', 'America/Toronto')).toBe(at('2026-03-08T05:00:00Z'));
    expect(startOfDay('2026-03-09', 'America/Toronto')).toBe(at('2026-03-09T04:00:00Z'));
    // Midnight does not exist on this day in Santiago: clocks go from 23:59 to 01:00.
    expect(dayKey(startOfDay('2026-09-06', 'America/Santiago'), 'America/Santiago')).toBe('2026-09-06');
  });

  it('splits time over midnight without losing seconds', () => {
    expect(splitByDay(at('2026-01-01T23:59:00Z'), at('2026-01-02T00:02:00Z'), 'UTC')).toEqual([
      { day: '2026-01-01', seconds: 60 },
      { day: '2026-01-02', seconds: 120 },
    ]);
  });

  it.each(['UTC', 'America/Toronto', 'Asia/Kolkata', 'America/Santiago', 'Australia/Lord_Howe'])(
    'conserves the total in %s',
    (zone) => {
      const from = at('2026-03-01T12:34:56.789Z');
      const to = at('2026-11-15T01:02:03.456Z');
      const parts = splitByDay(from, to, zone);
      expect(parts.reduce((sum, { seconds }) => sum + seconds, 0)).toBe(Math.floor((to - from) / 1000));
      expect(new Set(parts.map(({ day }) => day)).size).toBe(parts.length);
    },
  );

  it('returns nothing for time that runs backwards', () => {
    expect(splitByDay(2000, 1000, 'UTC')).toEqual([]);
  });
});

describe('durations', () => {
  it.each([
    ['30m', 1_800_000],
    ['1d12h', 129_600_000],
    ['2 H', 7_200_000],
  ])('reads %s', (text, expected) => expect(parseDuration(text)).toBe(expected));

  it.each(['', 'soon', '10', '0m', '5y', '-3h'])('rejects "%s"', (text) =>
    expect(parseDuration(text)).toBeNull(),
  );

  it('shows the two largest units', () => {
    expect(formatDuration(93_784)).toBe('1d 2h');
    expect(formatDuration(3_605)).toBe('1h');
    expect(formatDuration(0)).toBe('0s');
  });
});
