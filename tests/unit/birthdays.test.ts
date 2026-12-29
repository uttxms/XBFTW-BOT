import { expect, it } from 'vitest';
import { nextCelebration } from '../../src/features/birthdays/birthday-service.js';

it.each([
  ['later this year', { month: 3, day: 14 }, '2026-01-01', '2026-03-14'],
  ['today', { month: 3, day: 14 }, '2026-03-14', '2026-03-14'],
  ['next year', { month: 3, day: 14 }, '2026-03-15', '2027-03-14'],
  ['February 29 in a leap year', { month: 2, day: 29 }, '2028-02-28', '2028-02-29'],
  ['February 29 in another year', { month: 2, day: 29 }, '2026-02-01', '2026-02-28'],
  ['February 29 after it was celebrated', { month: 2, day: 29 }, '2027-03-01', '2028-02-29'],
])('finds the next celebration: %s', (_name, birthday, today, expected) => {
  expect(nextCelebration(birthday, today)).toBe(expected);
});
