import { modal } from '../../../core/command.js';
import { respond, success } from '../../../core/ui.js';
import { renderTemplate } from '../onboarding-service.js';

export default modal({
  id: 'greetings',
  permissions: ['ManageGuild'],
  async execute({ settings }, interaction) {
    const { onboarding } = await settings.update(
      interaction.guildId,
      interaction.user.id,
      'Welcome and goodbye messages edited',
      (draft) => {
        draft.onboarding.welcomeMessage = interaction.fields.getTextInputValue('welcome');
        draft.onboarding.goodbyeMessage = interaction.fields.getTextInputValue('goodbye');
      },
    );
    const values = {
      user: `<@${interaction.user.id}>`,
      username: interaction.user.username,
      server: interaction.guild.name,
      count: interaction.guild.memberCount,
    };
    await respond(
      interaction,
      success('Messages saved. This is how they look').addFields(
        { name: 'Welcome', value: renderTemplate(onboarding.welcomeMessage, values).slice(0, 1024) },
        { name: 'Goodbye', value: renderTemplate(onboarding.goodbyeMessage, values).slice(0, 1024) },
      ),
    );
  },
});
