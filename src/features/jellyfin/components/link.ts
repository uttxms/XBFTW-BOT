import { MessageFlags } from 'discord.js';
import { component } from '../../../core/command.js';
import { UserError } from '../../../core/errors.js';
import { success } from '../../../core/ui.js';
import { ask } from '../../../services/integrations/http-client.js';

export default component({
  id: 'jellyfin-link',
  async execute({ jellyfin }, interaction) {
    // A new message, so that the code stays readable when it was not entered yet.
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const name = await ask('Jellyfin', () => jellyfin.finishLink(interaction.user.id));
    if (!name)
      throw new UserError('Jellyfin has not seen the code yet. Enter it, then press the button again.');
    await interaction.editReply({
      embeds: [success(`Linked to ${name}`, 'What you watch now counts. `/jellyfin unlink` ends this.')],
    });
  },
});
