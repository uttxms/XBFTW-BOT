import { SlashCommandBuilder } from 'discord.js';
import type { EscalationRule } from '../../../config/settings.js';
import { slashCommand, subcommands } from '../../../core/command.js';
import { UserError } from '../../../core/errors.js';
import { MAX_TIMEOUT_MS } from '../moderation-service.js';
import { formatDuration } from '../../../core/time.js';
import { embed, success } from '../../../core/ui.js';
import { readDuration } from '../options.js';

const describe = (rule: EscalationRule): string =>
  `**${rule.warnings} warnings** in ${rule.withinDays} days: ${rule.action}` +
  (rule.action === 'timeout' ? ` for ${formatDuration(rule.minutes * 60)}` : '');

export default slashCommand({
  category: 'moderation',
  permissions: ['ManageGuild'],
  defer: 'private',
  data: new SlashCommandBuilder()
    .setName('escalation')
    .setDescription('Act automatically when someone collects warnings')
    .addSubcommand((sub) => sub.setName('list').setDescription('Show the rules'))
    .addSubcommand((sub) =>
      sub
        .setName('set')
        .setDescription('Add a rule, or replace the one for that number of warnings')
        .addIntegerOption((option) =>
          option
            .setName('warnings')
            .setDescription('How many warnings')
            .setMinValue(1)
            .setMaxValue(50)
            .setRequired(true),
        )
        .addStringOption((option) =>
          option
            .setName('action')
            .setDescription('What to do')
            .setRequired(true)
            .addChoices(
              { name: 'Time out', value: 'timeout' },
              { name: 'Kick', value: 'kick' },
              { name: 'Ban', value: 'ban' },
            ),
        )
        .addIntegerOption((option) =>
          option
            .setName('within-days')
            .setDescription('Count warnings this recent. Default 30')
            .setMinValue(1)
            .setMaxValue(365),
        )
        .addStringOption((option) =>
          option.setName('duration').setDescription('Timeout length, for example 1h or 7d. Default 1h'),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription('Delete a rule')
        .addIntegerOption((option) =>
          option
            .setName('warnings')
            .setDescription('The number of warnings')
            .setMinValue(1)
            .setRequired(true),
        ),
    ),
  execute: subcommands({
    async list({ settings }, interaction) {
      const { escalation } = settings.get(interaction.guildId).moderation;
      await interaction.editReply({
        embeds: [
          embed('info', 'Escalation rules', escalation.map(describe).join('\n') || 'There are no rules yet.'),
        ],
      });
    },
    async set({ settings }, interaction) {
      const { options } = interaction;
      const durationMs = readDuration(interaction, false) ?? 3_600_000;
      if (durationMs > MAX_TIMEOUT_MS) throw new UserError('A timeout can last up to 28 days.');
      const rule: EscalationRule = {
        warnings: options.getInteger('warnings', true),
        withinDays: options.getInteger('within-days') ?? 30,
        action: options.getString('action', true) as EscalationRule['action'],
        minutes: Math.max(1, Math.round(durationMs / 60_000)),
      };
      await settings.update(
        interaction.guildId,
        interaction.user.id,
        `Escalation rule set: ${describe(rule)}`,
        ({ moderation }) => {
          moderation.escalation = [
            ...moderation.escalation.filter((other) => other.warnings !== rule.warnings),
            rule,
          ].sort((a, b) => a.warnings - b.warnings);
        },
      );
      await interaction.editReply({ embeds: [success('Rule saved', describe(rule))] });
    },
    async remove({ settings }, interaction) {
      const warnings = interaction.options.getInteger('warnings', true);
      const { escalation } = settings.get(interaction.guildId).moderation;
      if (!escalation.some((rule) => rule.warnings === warnings)) {
        throw new UserError(`There is no rule for ${warnings} warnings.`);
      }
      await settings.update(
        interaction.guildId,
        interaction.user.id,
        `Escalation rule for ${warnings} warnings removed`,
        ({ moderation }) => {
          moderation.escalation = moderation.escalation.filter((rule) => rule.warnings !== warnings);
        },
      );
      await interaction.editReply({ embeds: [success('Rule removed')] });
    },
  }),
});
