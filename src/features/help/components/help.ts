import { component, type CommandCategory } from '../../../core/command.js';
import { renderHelp } from '../view.js';

export default component({
  id: 'help',
  async execute(ctx, interaction, [category, page = '0']) {
    const viewer = { userId: interaction.user.id, permissions: interaction.memberPermissions };
    const chosen = interaction.isStringSelectMenu() ? interaction.values[0] : category;
    await interaction.update(
      renderHelp(ctx, viewer, (chosen ?? null) as CommandCategory | null, Number(page)),
    );
  },
});
