import { SlashCommandBuilder } from 'discord.js';
import { slashCommand, subcommands } from '../../../core/command.js';
import { UserError } from '../../../core/errors.js';
import { confirm, success } from '../../../core/ui.js';
import type { Dataset } from '../../analytics/export-service.js';
import { privacyNotice } from '../notice.js';

const PERSONAL_DATA: Dataset[] = ['messages', 'activity', 'games', 'sessions', 'events', 'cases', 'members'];

export default slashCommand({
  category: 'privacy',
  cooldown: 10,
  defer: 'private',
  data: new SlashCommandBuilder()
    .setName('privacy')
    .setDescription('See and control what the bot records about you')
    .addSubcommand((sub) => sub.setName('info').setDescription('What is recorded here, and for how long'))
    .addSubcommand((sub) =>
      sub.setName('opt-out').setDescription('Stop recording your activity in this server'),
    )
    .addSubcommand((sub) => sub.setName('opt-in').setDescription('Allow recording your activity again'))
    .addSubcommand((sub) => sub.setName('export').setDescription('Get a copy of what is stored about you'))
    .addSubcommand((sub) =>
      sub.setName('delete').setDescription('Delete your stored activity in this server'),
    ),
  execute: subcommands({
    async info({ settings, policy }, interaction) {
      const optedOut = policy.isOptedOut(interaction.guildId, interaction.user.id);
      await interaction.editReply({
        embeds: [
          privacyNotice(settings.get(interaction.guildId)).setFooter({
            text: optedOut ? 'You have opted out.' : 'You have not opted out.',
          }),
        ],
      });
    },
    async 'opt-out'({ settings, policy, sessions }, interaction) {
      const { guildId, user } = interaction;
      if (!settings.get(guildId).privacy.allowOptOut) {
        throw new UserError(
          'The admins of this server do not allow opting out. You can still delete your data.',
        );
      }
      await policy.setOptOut(guildId, user.id, true);
      sessions.endMember(guildId, user.id);
      await interaction.editReply({
        embeds: [
          success(
            'You opted out',
            'Your messages, reactions, voice, presence and commands are no longer recorded here, and you do not appear ' +
              'on leaderboards. Joining, leaving, role changes and moderation are still recorded.\n\n' +
              'To remove what is stored already, use `/privacy delete`.',
          ),
        ],
      });
    },
    async 'opt-in'({ policy }, interaction) {
      await policy.setOptOut(interaction.guildId, interaction.user.id, false);
      await interaction.editReply({
        embeds: [success('You opted in', 'Your activity is recorded from now on.')],
      });
    },
    async export({ exports }, interaction) {
      const files = [];
      const cut: string[] = [];
      for (const dataset of PERSONAL_DATA) {
        const result = await exports.csv(interaction.guildId, dataset, 'all', interaction.user.id);
        if (result) files.push(result.file);
        if (result?.truncated) cut.push(dataset);
      }
      if (files.length === 0) throw new UserError('Nothing is stored about you in this server.');
      await interaction.editReply({
        embeds: [
          success(
            'Your data in this server',
            cut.length > 0 ? `Only the newest 100,000 rows are included for: ${cut.join(', ')}.` : undefined,
          ),
        ],
        files,
      });
    },
    async delete({ data }, interaction) {
      const confirmed = await confirm(interaction, {
        title: 'Delete your activity data?',
        description:
          'This deletes your stored messages, events, sessions, totals and streaks in this server. It cannot be undone. ' +
          'Moderation cases stay. Recording goes on unless you also opt out.',
        confirmLabel: 'Delete my data',
      });
      if (!confirmed) return;
      const deleted = await data.deleteMember(interaction.guildId, interaction.user.id, interaction.user.id);
      await interaction.editReply({
        embeds: [success('Your data was deleted', `${deleted.toLocaleString('en-US')} records removed.`)],
      });
    },
  }),
});
