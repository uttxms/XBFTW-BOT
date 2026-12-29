import type { Guild, GuildMember } from 'discord.js';
import { cleanText, withRetry, type Database } from '../../core/database.js';
import type { BotEvent } from '../../pipeline/events.js';
import type { PipelineHandler } from '../../pipeline/pipeline.js';

/** Keeps one row per member with join and leave times. */
export class MemberDirectory implements PipelineHandler {
  readonly name = 'member-directory';
  readonly role = 'recorder';

  constructor(private readonly db: Database) {}

  async handle(event: BotEvent): Promise<void> {
    if (event.type === 'member.join') {
      const { live: member } = event;
      const row = describeMember(member);
      await withRetry(() =>
        this.db.member.upsert({
          where: { guildId_userId: { guildId: row.guildId, userId: row.userId } },
          create: { ...row, joinCount: 1 },
          // Someone who left and came back goes through onboarding again.
          update: {
            ...row,
            leftAt: null,
            joinCount: { increment: 1 },
            verifiedAt: null,
            rolesSelectedAt: null,
            onboardingCompletedAt: null,
          },
        }),
      );
    } else if (event.type === 'member.leave' && event.userId) {
      const { guildId, userId, occurredAt } = event;
      await withRetry(() =>
        this.db.member.updateMany({ where: { guildId, userId, leftAt: null }, data: { leftAt: occurredAt } }),
      );
    }
  }

  /** Brings the table in line with the server after downtime. */
  async synchronize(guild: Guild): Promise<void> {
    const members = await guild.members.fetch();
    const known = new Map(
      (await this.db.member.findMany({ where: { guildId: guild.id, leftAt: null } })).map((row) => [
        row.userId,
        row,
      ]),
    );
    for (const member of members.values()) {
      const row = describeMember(member);
      const stored = known.get(member.id);
      known.delete(member.id);
      const unchanged =
        stored?.username === row.username &&
        stored.displayName === row.displayName &&
        stored.joinedAt?.getTime() === row.joinedAt?.getTime();
      if (unchanged) continue;
      // Same person, different join time: they left and returned while the bot was away.
      const rejoined = stored && stored.joinedAt?.getTime() !== row.joinedAt?.getTime();
      await this.db.member.upsert({
        where: { guildId_userId: { guildId: row.guildId, userId: row.userId } },
        create: { ...row, joinCount: 1 },
        update: { ...row, leftAt: null, ...((rejoined || !stored) && { joinCount: { increment: 1 } }) },
      });
    }
    // These left while nobody was watching. The time stored is when it was noticed.
    await this.db.member.updateMany({
      where: { guildId: guild.id, userId: { in: [...known.keys()] } },
      data: { leftAt: new Date() },
    });
  }
}

/** The stored form of a member, without anything onboarding adds later. */
export function describeMember(member: GuildMember) {
  return {
    guildId: member.guild.id,
    userId: member.id,
    username: cleanText(member.user.username),
    displayName: cleanText(member.displayName),
    isBot: member.user.bot,
    accountCreatedAt: member.user.createdAt,
    joinedAt: member.joinedAt,
  };
}
