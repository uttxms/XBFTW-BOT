import { ActionRowBuilder, ButtonBuilder, ButtonStyle, SlashCommandBuilder } from 'discord.js';
import { slashCommand, subcommands } from '../../../core/command.js';
import { UserError } from '../../../core/errors.js';
import { embed, success } from '../../../core/ui.js';
import { ask, IntegrationError } from '../../../services/integrations/http-client.js';

export default slashCommand({
  category: 'general',
  cooldown: 10,
  defer: 'private',
  data: new SlashCommandBuilder()
    .setName('jellyfin')
    .setDescription('Connect your Jellyfin account')
    .addSubcommand((sub) =>
      sub.setName('link').setDescription('Count what you watch in leaderboards, profiles and /wrapped'),
    )
    .addSubcommand((sub) =>
      sub.setName('unlink').setDescription('Disconnect, and delete your watch history from the bot'),
    ),
  execute: subcommands({
    async link({ jellyfin }, interaction) {
      const code = await ask('Jellyfin', () => jellyfin.startLink(interaction.user.id)).catch(
        (error: unknown) => {
          if (error instanceof IntegrationError && error.status === 401) {
            throw new UserError('Quick Connect is turned off in Jellyfin. Its admin can turn it on.');
          }
          throw error;
        },
      );
      await interaction.editReply({
        embeds: [
          embed(
            'info',
            `Your code: ${code}`,
            [
              '1. Open Jellyfin where you are signed in.',
              '2. Open your user menu and choose **Quick Connect**.',
              `3. Enter \`${code}\`, then press the button below. The code works for about 10 minutes.`,
              '',
              'Everyone in this server can then see what you watch and for how long. The bot does not get your password.',
            ].join('\n'),
          ),
        ],
        components: [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
              .setCustomId('jellyfin-link')
              .setLabel('I entered the code')
              .setStyle(ButtonStyle.Primary),
          ),
        ],
      });
    },
    async unlink({ jellyfin }, interaction) {
      if (!(await jellyfin.unlink(interaction.user.id))) {
        throw new UserError('No Jellyfin account is linked to you.');
      }
      await interaction.editReply({
        embeds: [success('Jellyfin unlinked', 'Your watch history was deleted from the bot.')],
      });
    },
  }),
});
