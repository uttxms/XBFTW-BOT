import type { GuildSettings } from '../../config/settings.js';
import { embed } from '../../core/ui.js';

const days = (count: number): string => (count === 0 ? 'until an admin deletes it' : `for ${count} days`);

/** Explains what is recorded, from the settings that are in force. */
export function privacyNotice({ logging, privacy }: GuildSettings) {
  const records = (name: (typeof logging.disabledCategories)[number]) =>
    !logging.disabledCategories.includes(name);
  const items = [
    ...(records('messages')
      ? [
          logging.storeContent
            ? `**Messages**, including their text, edits and deletions. Text is kept ${days(logging.contentRetentionDays)}. Files are not saved, only their names and sizes.`
            : '**Messages**: when and where, but not their text.',
        ]
      : []),
    ...(records('reactions') ? ['**Reactions** you add and receive.'] : []),
    ...(records('voice')
      ? [
          '**Voice**: which channel, how long, and whether you stream, use a camera, or are muted. Never any audio.',
        ]
      : []),
    ...(records('presence')
      ? ['**Presence**: your status, and the games and activities Discord shows.']
      : []),
    '**Membership and moderation**: joins, roles, nicknames, and actions by moderators.',
    ...(records('commands') ? ['**Commands** you use with this bot.'] : []),
  ];
  const excluded = logging.contentExclusions.map((id) => `<#${id}>`).join(' ');
  return embed(
    'info',
    'What this bot records',
    [
      'This server uses a bot that records activity, for moderation and for activity statistics. It records:',
      items.map((item) => `• ${item}`).join('\n'),
      `Events are kept ${days(logging.eventRetentionDays)}. Daily totals are kept until deleted.`,
      ...(excluded ? [`Message text is never stored from: ${excluded}`] : []),
      'Only the admins of this server and the bot owner can access this data. It is not shared with other servers.',
      '**Your choices**\n' +
        [
          ...(privacy.allowOptOut ? ['`/privacy opt-out` stops recording your activity.'] : []),
          '`/privacy export` sends you what is stored about you.',
          '`/privacy delete` deletes your activity data. Moderation cases stay.',
        ].join('\n'),
    ].join('\n\n'),
  );
}
