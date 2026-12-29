import { cleanText, Prisma, withRetry, type Database } from '../../core/database.js';
import { UserError } from '../../core/errors.js';
import type { ModerationCase } from '../../generated/prisma/client.js';
import type { CaseSource, CaseStatus, CaseType } from '../../generated/prisma/enums.js';

export interface NewCase {
  guildId: string;
  type: CaseType;
  source: CaseSource;
  status?: CaseStatus;
  targetId?: string | null;
  moderatorId: string;
  reason: string;
  details?: Prisma.InputJsonObject;
  auditEntryId?: string;
  createdAt?: Date;
  expiresAt?: Date | null;
}

export class CaseRepository {
  constructor(private readonly db: Database) {}

  /** Numbers count up per server without gaps, because the counter and the case commit together. */
  async create(input: NewCase): Promise<ModerationCase> {
    return this.db.$transaction(async (tx) => {
      const { caseSequence } = await tx.guild.update({
        where: { id: input.guildId },
        data: { caseSequence: { increment: 1 } },
        select: { caseSequence: true },
      });
      return tx.moderationCase.create({
        data: { ...input, reason: cleanText(input.reason), number: caseSequence },
      });
    });
  }

  /** Stores an action read from the audit log. Returns null when that entry is stored already. */
  async createFromAuditLog(input: NewCase & { auditEntryId: string }): Promise<ModerationCase | null> {
    try {
      return await withRetry(() => this.create({ ...input, status: 'APPLIED' }));
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return null;
      throw error;
    }
  }

  async setStatus(guildId: string, number: number, status: CaseStatus, details?: Prisma.InputJsonObject) {
    return withRetry(() =>
      this.db.moderationCase.update({
        where: { guildId_number: { guildId, number } },
        data: { status, ...(details && { details }), ...(status !== 'APPLIED' && { expiresAt: null }) },
      }),
    );
  }

  async get(guildId: string, number: number) {
    const found = await this.db.moderationCase.findUnique({
      where: { guildId_number: { guildId, number } },
      include: { edits: { orderBy: { id: 'asc' } } },
    });
    if (!found) throw new UserError(`There is no case #${number} in this server.`);
    return found;
  }

  async list(guildId: string, filter: { targetId?: string; type?: CaseType }, page: number, size: number) {
    const where = {
      guildId,
      ...(filter.targetId && { targetId: filter.targetId }),
      ...(filter.type && { type: filter.type }),
    };
    const [total, cases] = await Promise.all([
      this.db.moderationCase.count({ where }),
      this.db.moderationCase.findMany({
        where,
        orderBy: { number: 'desc' },
        skip: page * size,
        take: size,
      }),
    ]);
    return { total, cases };
  }

  async editReason(guildId: string, number: number, editorId: string, reason: string): Promise<void> {
    const current = await this.get(guildId, number);
    await this.db.$transaction([
      this.db.moderationCase.update({
        where: { guildId_number: { guildId, number } },
        data: { reason: cleanText(reason) },
      }),
      this.db.caseEdit.create({
        data: { guildId, number, editorId, change: `Reason was: ${current.reason}` },
      }),
    ]);
  }

  /** Keeps the case in the history but stops it from counting towards escalation. */
  async void(guildId: string, number: number, editorId: string, why: string): Promise<void> {
    const current = await this.get(guildId, number);
    if (current.status === 'VOIDED') throw new UserError(`Case #${number} is void already.`);
    await this.db.$transaction([
      this.db.moderationCase.update({
        where: { guildId_number: { guildId, number } },
        data: { status: 'VOIDED' },
      }),
      this.db.caseEdit.create({ data: { guildId, number, editorId, change: cleanText(`Voided: ${why}`) } }),
    ]);
  }

  async countWarnings(guildId: string, targetId: string, since: Date): Promise<number> {
    return this.db.moderationCase.count({
      where: { guildId, targetId, type: 'WARN', status: 'APPLIED', createdAt: { gte: since } },
    });
  }

  async expiredBans(now: Date) {
    return this.db.moderationCase.findMany({
      where: { type: 'BAN', status: 'APPLIED', expiresAt: { lte: now } },
      take: 50,
    });
  }

  /** A newer ban or unban replaces the timer of an older temporary ban. */
  async clearBanTimers(guildId: string, targetId: string, exceptNumber = 0): Promise<void> {
    await this.db.moderationCase.updateMany({
      where: {
        guildId,
        targetId,
        type: 'BAN',
        expiresAt: { not: null },
        number: { not: exceptNumber },
      },
      data: { expiresAt: null },
    });
  }
}
