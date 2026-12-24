import type { ChatInputCommandInteraction } from 'discord.js';
import type { AppContext } from '../../app.js';
import type { ComponentInteraction } from '../../core/command.js';
import { confirm, success } from '../../core/ui.js';
import { visibleChannels } from './snapshots.js';
import type { LockdownResult } from './lock-service.js';

/** Shared by /lockdown and the button under a raid alert. */
export async function confirmAndLock(
  { locks }: AppContext,
  interaction: ChatInputCommandInteraction<'cached'> | ComponentInteraction,
  reason: string,
): Promise<void> {
  const confirmed = await confirm(interaction, {
    title: 'Lock down the whole server?',
    description:
      `Members will not be able to write, react or speak in about ${visibleChannels(interaction.guild).length} channels. ` +
      'Staff roles keep access. I save every permission first and restore it when you lift the lockdown.\n\n' +
      `**Reason:** ${reason}`,
    confirmLabel: 'Lock down',
  });
  if (!confirmed) return;
  const result = await locks.startLockdown(interaction.guild, interaction.member, reason);
  await interaction.editReply({
    embeds: [
      describeLockdown('The server is locked down', 'locked', result, 'Use /lockdown lift to end it.'),
    ],
    components: [],
  });
}

export function describeLockdown(title: string, verb: string, result: LockdownResult, note: string) {
  const { record, changed, failed } = result;
  return success(
    title,
    [
      `${changed} channel${changed === 1 ? '' : 's'} ${verb}. ${note}`,
      ...(failed.length > 0
        ? [
            `I could not change: ${failed
              .slice(0, 40)
              .map((id) => `<#${id}>`)
              .join(' ')}`,
          ]
        : []),
    ].join('\n'),
  ).setFooter({ text: `Case #${record.number}` });
}
