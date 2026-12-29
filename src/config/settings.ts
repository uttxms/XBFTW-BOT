import { z } from 'zod';
import { isTimeZone } from '../core/time.js';

/** What the bot records. Each category can be turned off per server. */
export const LOG_CATEGORIES = [
  'messages',
  'reactions',
  'voice',
  'presence',
  'members',
  'server',
  'moderation',
  'commands',
  'onboarding',
  'audit',
] as const;
export type LogCategory = (typeof LOG_CATEGORIES)[number];

/**
 * Recorded like the rest, but only posted to Discord when given a channel of their own,
 * because they would bury everything else.
 */
export const QUIET_CATEGORIES: ReadonlySet<LogCategory> = new Set(['reactions', 'presence', 'commands']);

const id = z.string().regex(/^\d{17,20}$/);
const channel = id.nullable().default(null);

export const escalationRule = z.object({
  warnings: z.int().min(1).max(50),
  withinDays: z.int().min(1).max(365),
  action: z.enum(['timeout', 'kick', 'ban']),
  /** For timeouts. Ignored by the other actions. */
  minutes: z
    .int()
    .min(1)
    .max(28 * 24 * 60)
    .default(60),
});
export type EscalationRule = z.infer<typeof escalationRule>;

export const guildSettings = z.object({
  timezone: z.string().refine(isTimeZone, 'is not a known time zone').default('UTC'),
  logging: z
    .object({
      disabledCategories: z.array(z.enum(LOG_CATEGORIES)).default([]),
      defaultChannelId: channel,
      channels: z.partialRecord(z.enum(LOG_CATEGORIES), id).default({}),
      storeContent: z.boolean().default(true),
      /** Whether edit and delete posts in the log channel quote the message. */
      showContentInChannel: z.boolean().default(true),
      /** Channels and categories whose message content is never stored. */
      contentExclusions: z.array(id).max(200).default([]),
      /** 0 keeps data forever. */
      contentRetentionDays: z.int().min(0).max(3650).default(90),
      eventRetentionDays: z.int().min(0).max(3650).default(365),
    })
    .prefault({}),
  moderation: z
    .object({
      alertChannelId: channel,
      dmTargets: z.boolean().default(true),
      escalation: z.array(escalationRule).max(10).default([]),
      exemptRoleIds: z.array(id).max(50).default([]),
      exemptChannelIds: z.array(id).max(50).default([]),
      antiSpam: z
        .object({
          enabled: z.boolean().default(false),
          maxMessages: z.int().min(3).max(50).default(7),
          windowSeconds: z.int().min(2).max(60).default(6),
          maxDuplicates: z.int().min(2).max(20).default(4),
          maxMentions: z.int().min(2).max(50).default(8),
          blockInvites: z.boolean().default(false),
          action: z.enum(['delete', 'warn', 'timeout', 'kick']).default('timeout'),
          timeoutMinutes: z.int().min(1).max(1440).default(10),
        })
        .prefault({}),
      antiRaid: z
        .object({
          enabled: z.boolean().default(true),
          joins: z.int().min(3).max(100).default(10),
          windowSeconds: z.int().min(5).max(600).default(30),
        })
        .prefault({}),
      suspiciousJoins: z
        .object({
          enabled: z.boolean().default(true),
          minAccountAgeDays: z.int().min(0).max(365).default(7),
        })
        .prefault({}),
    })
    .prefault({}),
  onboarding: z
    .object({
      welcomeChannelId: channel,
      welcomeMessage: z.string().max(1500).default('Welcome to {server}, {user}! You are member #{count}.'),
      goodbyeChannelId: channel,
      goodbyeMessage: z.string().max(1500).default('{username} has left {server}.'),
      defaultRoleIds: z.array(id).max(10).default([]),
      verification: z
        .object({
          enabled: z.boolean().default(false),
          roleId: channel,
          /** When set, members must answer it before they are verified. */
          question: z.string().max(45).default(''),
          answer: z.string().max(100).default(''),
        })
        .prefault({}),
      requireRoleSelection: z.boolean().default(false),
    })
    .prefault({}),
  jellyfin: z
    .object({
      /** Where new films and episodes are announced. */
      arrivalsChannelId: channel,
    })
    .prefault({}),
  birthdays: z
    .object({
      /** Where birthdays are announced. */
      channelId: channel,
    })
    .prefault({}),
  privacy: z
    .object({
      noticeChannelId: channel,
      noticeMessageId: channel,
    })
    .prefault({}),
});

export type GuildSettings = z.infer<typeof guildSettings>;

export function defaultSettings(): GuildSettings {
  return guildSettings.parse({});
}
