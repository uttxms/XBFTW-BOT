import { SlashCommandBuilder } from 'discord.js';
import { slashCommand } from '../../../core/command.js';
import { respond } from '../../../core/ui.js';
import { renderCommandHelp, renderHelp, usableCommands } from '../view.js';

export default slashCommand({
  category: 'general',
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('Show the commands you can use')
    .addStringOption((option) =>
      option.setName('command').setDescription('Details for one command').setAutocomplete(true),
    ),
  autocomplete(ctx, interaction) {
    const typed = interaction.options.getFocused().toLowerCase();
    const viewer = { userId: interaction.user.id, permissions: interaction.memberPermissions };
    return usableCommands(ctx, viewer)
      .map((command) => command.data.name)
      .filter((name) => name.toLowerCase().includes(typed))
      .map((name) => ({ name, value: name }));
  },
  async execute(ctx, interaction) {
    const viewer = { userId: interaction.user.id, permissions: interaction.memberPermissions };
    const name = interaction.options.getString('command');
    await respond(
      interaction,
      name ? renderCommandHelp(ctx, viewer, name) : renderHelp(ctx, viewer, null, 0),
    );
  },
});
