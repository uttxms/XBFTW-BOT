import { escapeMarkdown, SlashCommandBuilder } from 'discord.js';
import { slashCommand } from '../../../core/command.js';
import { formatDuration } from '../../../core/time.js';
import { embed } from '../../../core/ui.js';
import { ask } from '../../../services/integrations/http-client.js';
import type { Playing } from '../../../services/integrations/jellyfin.js';
import { episodeCode } from '../jellyfin-service.js';

function describe({ media, position, paused }: Playing): string {
  const title = media.series
    ? `**${escapeMarkdown(media.series)}** ${[episodeCode(media), escapeMarkdown(media.title)].filter(Boolean).join(' ')}`
    : `**${escapeMarkdown(media.title)}**${media.year ? ` (${media.year})` : ''}`;
  const progress = media.seconds
    ? `${formatDuration(position)} of ${formatDuration(media.seconds)}`
    : formatDuration(position);
  return `${paused ? '⏸️' : '▶️'} ${title}\n${progress}`;
}

export default slashCommand({
  category: 'general',
  cooldown: 5,
  defer: 'public',
  data: new SlashCommandBuilder()
    .setName('nowplaying')
    .setDescription('Show what is being watched on Jellyfin'),
  async execute({ jellyfin }, interaction) {
    const playing = await ask('Jellyfin', () => jellyfin.api.playing());
    const members = await jellyfin.membersByAccount(
      interaction.guildId,
      playing.flatMap(({ jellyfinId }) => jellyfinId ?? []),
    );
    // People who did not link their account may not be in this server, so they are not named.
    const lines = playing.map((entry) => {
      const member = entry.jellyfinId ? members.get(entry.jellyfinId) : undefined;
      return `${describe(entry)}, ${member ? `<@${member}>` : 'someone who is not linked'}`;
    });
    await interaction.editReply({
      embeds: [
        embed('info', 'Now playing on Jellyfin', lines.join('\n\n') || 'Nobody is watching right now.'),
      ],
    });
  },
});
