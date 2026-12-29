import { component } from '../../../core/command.js';
import { renderCases } from '../case-list.js';

export default component({
  id: 'cases',
  permissions: ['ModerateMembers'],
  async execute(ctx, interaction, [target = 'all', page = '0']) {
    await interaction.deferUpdate();
    await interaction.editReply(
      await renderCases(ctx, interaction.guildId, target === 'all' ? null : target, Number(page)),
    );
  },
});
