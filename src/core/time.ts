const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
export const DAY_MS = 24 * HOUR;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let found = formatters.get(timeZone);
  if (!found) {
    found = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, found);
  }
  return found;
}

export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** The wall-clock time in a zone, encoded as if it were UTC. */
function wallClock(at: number, timeZone: string): number {
  const parts: Record<string, number> = {};
  for (const { type, value } of formatter(timeZone).formatToParts(at)) parts[type] = Number(value);
  return Date.UTC(parts.year ?? 0, (parts.month ?? 1) - 1, parts.day, parts.hour, parts.minute, parts.second);
}

/** Calendar day in a zone, as `YYYY-MM-DD`. */
export function dayKey(at: number, timeZone: string): string {
  return new Date(wallClock(at, timeZone)).toISOString().slice(0, 10);
}

/** Hour on the clock in a zone, from 0 to 23. */
export function hourOf(at: number, timeZone: string): number {
  return new Date(wallClock(at, timeZone)).getUTCHours();
}

export function addDays(day: string, count: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + count * DAY_MS).toISOString().slice(0, 10);
}

/** When a calendar day starts in a zone, including on days when clocks change. */
export function startOfDay(day: string, timeZone: string): number {
  const target = Date.parse(`${day}T00:00:00Z`);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const error = wallClock(guess, timeZone) - target;
    if (error === 0) return guess;
    guess -= error;
  }
  // Midnight was skipped by a clock change: take the first instant that belongs to the day.
  while (dayKey(guess, timeZone) < day) guess += 15 * MINUTE;
  return guess;
}

/** Splits whole seconds between two instants over the calendar days they fall on. */
export function splitByDay(
  from: number,
  to: number,
  timeZone: string,
): Array<{ day: string; seconds: number }> {
  const total = Math.floor((to - from) / SECOND);
  const result: Array<{ day: string; seconds: number }> = [];
  let counted = 0;
  let day = dayKey(from, timeZone);
  while (counted < total) {
    const next = addDays(day, 1);
    const until = Math.min(total, Math.ceil((startOfDay(next, timeZone) - from) / SECOND));
    if (until > counted) result.push({ day, seconds: until - counted });
    counted = Math.max(counted, until);
    day = next;
  }
  return result;
}

const UNITS: Record<string, number> = { s: SECOND, m: MINUTE, h: HOUR, d: DAY_MS, w: 7 * DAY_MS };

/** Parses `30m`, `2h`, `1d12h` and the like. Returns null when the text is not a duration. */
export function parseDuration(text: string): number | null {
  const compact = text.toLowerCase().replace(/\s+/g, '');
  if (!/^(\d{1,6}[smhdw])+$/.test(compact)) return null;
  let total = 0;
  for (const [, amount, unit] of compact.matchAll(/(\d+)([smhdw])/g)) {
    total += Number(amount) * (UNITS[unit ?? ''] ?? 0);
  }
  return total > 0 ? total : null;
}

/** `93784` becomes `1d 2h`. Shows the two largest units. */
export function formatDuration(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const parts = [
    [Math.floor(whole / 86400), 'd'],
    [Math.floor((whole % 86400) / 3600), 'h'],
    [Math.floor((whole % 3600) / 60), 'm'],
    [whole % 60, 's'],
  ] as const;
  const first = parts.findIndex(([amount]) => amount > 0);
  if (first === -1) return '0s';
  return parts
    .slice(first, first + 2)
    .filter(([amount]) => amount > 0)
    .map(([amount, unit]) => `${amount}${unit}`)
    .join(' ');
}
