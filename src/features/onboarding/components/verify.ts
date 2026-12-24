import { LabelBuilder, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import { component, modal } from '../../../core/command.js';
import { respond, success } from '../../../core/ui.js';

const DONE = success('You are verified', 'Welcome! You now have access to the server.');

export default [
  component({
    id: 'verify',
    async execute({ onboarding, settings }, interaction) {
      const { verification } = settings.get(interaction.guildId).onboarding;
      if (verification.enabled && verification.question) {
        await interaction.showModal(
          new ModalBuilder()
            .setCustomId('verify-answer')
            .setTitle('Verification')
            .addLabelComponents(
              new LabelBuilder()
                .setLabel(verification.question)
                .setTextInputComponent(
                  new TextInputBuilder()
                    .setCustomId('answer')
                    .setStyle(TextInputStyle.Short)
                    .setMaxLength(100),
                ),
            ),
        );
        return;
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await onboarding.verify(interaction.member);
      await respond(interaction, DONE);
    },
  }),
  modal({
    id: 'verify-answer',
    async execute({ onboarding }, interaction) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await onboarding.verify(interaction.member, interaction.fields.getTextInputValue('answer'));
      await respond(interaction, DONE);
    },
  }),
];
