import type { GuildSettings } from '../../config/settings.js';
import { DAY_MS } from '../../core/time.js';

type AntiSpam = GuildSettings['moderation']['antiSpam'];

export interface SpamInput {
  id: string;
  channelId: string;
  /** Guild and user, as one string. */
  sender: string;
  content: string;
  mentions: number;
}

interface Sent {
  at: number;
  id: string;
  channelId: string;
  fingerprint: string;
}

const INVITE = /(?:discord\.gg|discord(?:app)?\.com\/invite)\/[\w-]+/i;

/** Finds floods, repeats, mass mentions and invites. Keeps message ids in memory for one window only. */
export class SpamDetector {
  private readonly recent = new Map<string, Sent[]>();
  /** Senders of a flood that was just caught, and until when the rest of it counts as the same flood. */
  private readonly flooding = new Map<string, number>();

  /**
   * Returns why a message is spam and which messages belong to it, or null. `first` is false for messages that
   * trail behind a flood that was already caught: they should go too, but not lead to a second action.
   */
  inspect(input: SpamInput, rules: AntiSpam, now = Date.now()) {
    if ((this.flooding.get(input.sender) ?? 0) > now) {
      return {
        reason: 'Rest of a flood',
        first: false,
        messages: [{ id: input.id, channelId: input.channelId }],
      };
    }
    const windowStart = now - rules.windowSeconds * 1000;
    const history = (this.recent.get(input.sender) ?? []).filter((sent) => sent.at > windowStart);
    const current: Sent = {
      at: now,
      id: input.id,
      channelId: input.channelId,
      fingerprint: input.content.toLowerCase().replace(/\s+/g, ' ').trim(),
    };
    history.push(current);
    this.recent.set(input.sender, history);
    if (this.recent.size > 5_000) this.sweep(now);

    const repeats = history.filter((sent) => current.fingerprint && sent.fingerprint === current.fingerprint);
    if (input.mentions >= rules.maxMentions) {
      return this.caught(input.sender, `Mentioned ${input.mentions} people or roles at once`, [current]);
    }
    if (rules.blockInvites && INVITE.test(input.content)) {
      return this.caught(input.sender, 'Posted a server invite', [current]);
    }
    if (repeats.length >= rules.maxDuplicates) {
      this.flooding.set(input.sender, now + rules.windowSeconds * 1000);
      return this.caught(input.sender, `Sent the same message ${repeats.length} times`, repeats);
    }
    if (history.length >= rules.maxMessages) {
      this.flooding.set(input.sender, now + rules.windowSeconds * 1000);
      const reason = `Sent ${history.length} messages in ${rules.windowSeconds} seconds`;
      return this.caught(input.sender, reason, history);
    }
    return null;
  }

  private caught(sender: string, reason: string, messages: Sent[]) {
    // Start counting afresh, so one burst leads to one action.
    this.recent.delete(sender);
    return { reason, first: true, messages: messages.map(({ id, channelId }) => ({ id, channelId })) };
  }

  private sweep(now: number): void {
    for (const [sender, history] of this.recent) {
      if ((history.at(-1)?.at ?? 0) < now - 60_000) this.recent.delete(sender);
    }
    for (const [sender, until] of this.flooding) if (until <= now) this.flooding.delete(sender);
  }
}

/** Notices when unusually many people join at once. */
export class RaidDetector {
  private readonly joins = new Map<string, Array<{ at: number; userId: string }>>();
  private readonly quietUntil = new Map<string, number>();

  /** Returns the people who joined in the window when the limit is reached, at most once in 5 minutes. */
  record(
    guildId: string,
    userId: string,
    rules: GuildSettings['moderation']['antiRaid'],
    now = Date.now(),
  ): string[] | null {
    const recent = (this.joins.get(guildId) ?? []).filter(
      (join) => join.at > now - rules.windowSeconds * 1000,
    );
    recent.push({ at: now, userId });
    this.joins.set(guildId, recent);
    if (recent.length < rules.joins || (this.quietUntil.get(guildId) ?? 0) > now) return null;
    this.quietUntil.set(guildId, now + 5 * 60_000);
    return recent.map((join) => join.userId);
  }
}

/** Reasons to look twice at a new member. These are hints for moderators, never grounds for automatic action. */
export function suspicionsAbout(
  member: { accountCreatedAt: number; hasAvatar: boolean; username: string; previousCases: number },
  minAccountAgeDays: number,
  now = Date.now(),
): string[] {
  const reasons: string[] = [];
  const ageDays = Math.floor((now - member.accountCreatedAt) / DAY_MS);
  if (ageDays < minAccountAgeDays) {
    reasons.push(`The account is ${ageDays} day${ageDays === 1 ? '' : 's'} old`);
    if (!member.hasAvatar) reasons.push('It has no profile picture');
  }
  if (INVITE.test(member.username) || /https?:|\.(com|gg|ru|xyz)\b/i.test(member.username)) {
    reasons.push('The name contains a link');
  }
  if (member.previousCases > 0) {
    reasons.push(
      `They have ${member.previousCases} earlier moderation case${member.previousCases === 1 ? '' : 's'}`,
    );
  }
  return reasons;
}
