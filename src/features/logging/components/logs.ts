import type { LogCategory } from '../../../config/settings.js';
import { component } from '../../../core/command.js';
import { renderLogs } from '../search.js';

export default component({
  id: 'logs',
  permissions: ['ManageGuild'],
  async execute(ctx, interaction, [userId, channelId, category, page = '0']) {
    await interaction.deferUpdate();
    const filter = {
      userId: userId || null,
      channelId: channelId || null,
      category: (category || null) as LogCategory | null,
    };
    await interaction.editReply(await renderLogs(ctx, interaction.guildId, filter, Number(page)));
  },
});
