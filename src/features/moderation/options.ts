import type { ChatInputCommandInteraction, SlashCommandStringOption, User } from 'discord.js';
import { UserError } from '../../core/errors.js';
import { parseDuration } from '../../core/time.js';
import { success, truncate } from '../../core/ui.js';
import type { ModerationCase } from '../../generated/prisma/client.js';
import { pastTense, type MemberAction, type MemberActionResult } from './moderation-service.js';

export const reasonOption = (option: SlashCommandStringOption) =>
  option.setName('reason').setDescription('Why. Stored with the case').setMaxLength(400).setRequired(true);

export function readDuration(interaction: ChatInputCommandInteraction, required: true): number;
export function readDuration(interaction: ChatInputCommandInteraction, required: false): number | undefined;
export function readDuration(interaction: ChatInputCommandInteraction, required: boolean) {
  const text = interaction.options.getString('duration', required);
  if (!text) return undefined;
  const duration = parseDuration(text);
  if (!duration) throw new UserError('Write a duration like `30m`, `2h`, `7d` or `1d12h`.');
  return duration;
}

/** The reply after any action on a member. */
export function describeResult(action: MemberAction, target: User, result: MemberActionResult) {
  const { record, notified, escalation } = result;
  const lines = [`**Reason:** ${record.reason}`];
  if (record.expiresAt) lines.push(`**Ends:** <t:${Math.floor(record.expiresAt.getTime() / 1000)}:R>`);
  if (!['NOTE', 'UNBAN'].includes(action)) {
    lines.push(notified ? 'They got a direct message about it.' : 'I did not send them a direct message.');
  }
  if (escalation?.record) {
    lines.push(
      `Because of earlier warnings they were also **${pastTense(escalation.action)}** (case #${escalation.record.number}).`,
    );
  } else if (escalation?.failure) {
    lines.push(`An escalation rule applied, but it failed: ${escalation.failure}`);
  }
  return success(`${target.username} was ${pastTense(action)}`, lines.join('\n')).setFooter({
    text: `Case #${record.number}`,
  });
}

export function caseLine(record: ModerationCase): string {
  const at = Math.floor(record.createdAt.getTime() / 1000);
  const target = !record.targetId
    ? ''
    : ['PURGE', 'SLOWMODE', 'LOCK', 'UNLOCK'].includes(record.type)
      ? ` in <#${record.targetId}>`
      : ` for <@${record.targetId}>`;
  const status = record.status === 'APPLIED' ? '' : ` (${record.status.toLowerCase()})`;
  return `**#${record.number}** ${record.type.replaceAll('_', ' ').toLowerCase()}${target}${status} <t:${at}:R> by <@${record.moderatorId}>\n${truncate(record.reason, 150)}`;
}
