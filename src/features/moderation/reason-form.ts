import { LabelBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import type { MemberAction } from './moderation-service.js';

const TITLES: Partial<Record<MemberAction, string>> = {
  WARN: 'Warn member',
  TIMEOUT: 'Time out member',
  KICK: 'Kick member',
  BAN: 'Ban member',
};

/** Asks for a reason, and for a duration where it matters. Submitting it is the confirmation. */
export function reasonForm(
  action: MemberAction,
  userId: string,
  message?: { channelId: string; id: string },
): ModalBuilder {
  const form = new ModalBuilder()
    .setCustomId(['moderate', action, userId, ...(message ? [message.channelId, message.id] : [])].join(':'))
    .setTitle(TITLES[action] ?? 'Moderate member')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Reason')
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId('reason')
            .setStyle(TextInputStyle.Paragraph)
            .setMaxLength(400)
            .setRequired(true),
        ),
    );
  if (action !== 'TIMEOUT') return form;
  return form.addLabelComponents(
    new LabelBuilder()
      .setLabel('Duration')
      .setDescription('For example 30m, 2h or 7d')
      .setTextInputComponent(
        new TextInputBuilder().setCustomId('duration').setStyle(TextInputStyle.Short).setValue('1h'),
      ),
  );
}
