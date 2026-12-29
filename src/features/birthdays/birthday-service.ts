import type { Client } from 'discord.js';
import type { Database } from '../../core/database.js';
import type { Logger } from '../../core/logger.js';
import { addDays, dayKey, hourOf } from '../../core/time.js';
import type { PrivacyPolicy } from '../../services/privacy-policy.js';
import type { SettingsService } from '../../services/settings.js';

/** In the server's time zone. Late enough that people are awake to see it. */
export const ANNOUNCE_HOUR = 9;

export interface MonthDay {
  month: number;
  day: number;
}

const MONTHS = Array.from({ length: 12 }, (_, index) =>
  new Date(Date.UTC(2024, index)).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' }),
);
export const MONTH_CHOICES = MONTHS.map((name, index) => ({ name, value: index + 1 }));

export const describeDate = ({ month, day }: MonthDay): string => `${MONTHS[month - 1]} ${day}`;

/** Days in a month, where February has 29. */
export const longestMonth = (month: number): number => new Date(Date.UTC(2024, month, 0)).getUTCDate();

/** The first celebration on or after a calendar day, as `YYYY-MM-DD`. */
export function nextCelebration({ month, day }: MonthDay, today: string): string {
  const inYear = (year: number): string => {
    // In years without February 29, the last day of the month takes its place.
    const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return new Date(Date.UTC(year, month - 1, Math.min(day, last))).toISOString().slice(0, 10);
  };
  const year = Number(today.slice(0, 4));
  const thisYear = inYear(year);
  return thisYear >= today ? thisYear : inYear(year + 1);
}

/** Keeps the birthdays of each server, and congratulates people on the day. */
export class BirthdayService {
  constructor(
    private readonly client: Client,
    private readonly db: Database,
    private readonly settings: SettingsService,
    private readonly policy: PrivacyPolicy,
    private readonly logger: Logger,
  ) {}

  async save(guildId: string, userId: string, { month, day }: MonthDay): Promise<void> {
    await this.db.birthday.upsert({
      where: { guildId_userId: { guildId, userId } },
      create: { guildId, userId, month, day },
      update: { month, day },
    });
  }

  async remove(guildId: string, userId: string): Promise<boolean> {
    const { count } = await this.db.birthday.deleteMany({ where: { guildId, userId } });
    return count > 0;
  }

  /** Birthdays of current members, the next one first. */
  async upcoming(guildId: string) {
    const today = dayKey(Date.now(), this.settings.get(guildId).timezone);
    const rows = await this.db.birthday.findMany({ where: { guildId } });
    // Someone who left may come back, so their birthday stays, but it is not shown or announced.
    const present = new Set(
      (
        await this.db.member.findMany({
          where: { guildId, leftAt: null, userId: { in: rows.map(({ userId }) => userId) } },
          select: { userId: true },
        })
      ).map(({ userId }) => userId),
    );
    return rows
      .filter(({ userId }) => present.has(userId))
      .map((row) => {
        const next = nextCelebration(row, today);
        return { ...row, next, isToday: next === today, isTomorrow: next === addDays(today, 1) };
      })
      .sort((a, b) => a.next.localeCompare(b.next) || a.userId.localeCompare(b.userId));
  }

  /** Runs every few minutes, so a birthday is still announced when the bot was away in the morning. */
  async announce(): Promise<void> {
    for (const guild of this.client.guilds.cache.values()) {
      const { timezone, birthdays } = this.settings.get(guild.id);
      if (!birthdays.channelId || !this.policy.isAuthorized(guild.id)) continue;
      if (hourOf(Date.now(), timezone) < ANNOUNCE_HOUR) continue;
      await this.announceIn(guild.id, birthdays.channelId, new Date(dayKey(Date.now(), timezone)));
    }
  }

  private async announceIn(guildId: string, channelId: string, today: Date): Promise<void> {
    const due = (await this.upcoming(guildId)).filter(
      ({ isToday, announcedOn }) => isToday && announcedOn?.getTime() !== today.getTime(),
    );
    if (due.length === 0) return;
    const users = due.map(({ userId }) => userId);
    const mark = (announcedOn: Date | null) =>
      this.db.birthday.updateMany({ where: { guildId, userId: { in: users } }, data: { announcedOn } });
    // Noted before posting, so that a crash in between cannot congratulate someone twice.
    await mark(today);
    try {
      const channel = await this.client.channels.fetch(channelId);
      if (!channel?.isSendable()) throw new Error('The channel cannot be written to');
      const names = new Intl.ListFormat('en').format(users.map((id) => `<@${id}>`));
      await channel.send({ content: `🎂 Happy birthday, ${names}! 🎉`, allowedMentions: { users } });
    } catch (err) {
      this.logger.warn({ err, guildId, channelId }, 'Could not announce a birthday. Trying again soon');
      await mark(null);
    }
  }
}
