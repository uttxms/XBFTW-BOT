import { ChannelType, SlashCommandBuilder } from 'discord.js';
import type { GuildSettings } from '../../../config/settings.js';
import { slashCommand, subcommands } from '../../../core/command.js';
import { UserError } from '../../../core/errors.js';
import { embed, success } from '../../../core/ui.js';

type AntiSpam = GuildSettings['moderation']['antiSpam'];

export function toggled(list: string[], id: string): string[] {
  return list.includes(id) ? list.filter((other) => other !== id) : [...list, id];
}

export default slashCommand({
  category: 'moderation',
  permissions: ['ManageGuild'],
  defer: 'private',
  data: new SlashCommandBuilder()
    .setName('automod')
    .setDescription('Set up spam, raid and suspicious join detection')
    .addSubcommand((sub) => sub.setName('status').setDescription('Show the current rules'))
    .addSubcommand((sub) =>
      sub
        .setName('spam')
        .setDescription('Change the anti-spam rules. Options you leave out stay as they are')
        .addBooleanOption((option) => option.setName('enabled').setDescription('Turn anti-spam on or off'))
        .addStringOption((option) =>
          option
            .setName('action')
            .setDescription('What happens besides deleting the messages')
            .addChoices(
              { name: 'Only delete', value: 'delete' },
              { name: 'Warn', value: 'warn' },
              { name: 'Time out', value: 'timeout' },
              { name: 'Kick', value: 'kick' },
            ),
        )
        .addIntegerOption((option) =>
          option
            .setName('max-messages')
            .setDescription('Messages in the window')
            .setMinValue(3)
            .setMaxValue(50),
        )
        .addIntegerOption((option) =>
          option.setName('window').setDescription('Window in seconds').setMinValue(2).setMaxValue(60),
        )
        .addIntegerOption((option) =>
          option.setName('max-repeats').setDescription('Identical messages').setMinValue(2).setMaxValue(20),
        )
        .addIntegerOption((option) =>
          option
            .setName('max-mentions')
            .setDescription('Mentions in one message')
            .setMinValue(2)
            .setMaxValue(50),
        )
        .addBooleanOption((option) =>
          option.setName('block-invites').setDescription('Treat Discord invites as spam'),
        )
        .addIntegerOption((option) =>
          option.setName('timeout').setDescription('Timeout in minutes').setMinValue(1).setMaxValue(1440),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('raid')
        .setDescription('Alert when many people join at once')
        .addBooleanOption((option) => option.setName('enabled').setDescription('Turn alerts on or off'))
        .addIntegerOption((option) =>
          option.setName('joins').setDescription('Joins in the window').setMinValue(3).setMaxValue(100),
        )
        .addIntegerOption((option) =>
          option.setName('window').setDescription('Window in seconds').setMinValue(5).setMaxValue(600),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('suspicious-joins')
        .setDescription('Alert about new accounts and people with earlier cases')
        .addBooleanOption((option) => option.setName('enabled').setDescription('Turn alerts on or off'))
        .addIntegerOption((option) =>
          option
            .setName('min-account-age')
            .setDescription('Accounts younger than this many days are reported')
            .setMinValue(0)
            .setMaxValue(365),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('exempt')
        .setDescription('Add or remove an anti-spam exception')
        .addRoleOption((option) => option.setName('role').setDescription('Role to ignore'))
        .addChannelOption((option) =>
          option
            .setName('channel')
            .setDescription('Channel or category to ignore')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildCategory, ChannelType.GuildVoice),
        ),
    ),
  execute: subcommands({
    async status({ settings }, interaction) {
      const { antiSpam, antiRaid, suspiciousJoins, exemptChannelIds, exemptRoleIds, alertChannelId } =
        settings.get(interaction.guildId).moderation;
      const state = (on: boolean) => (on ? 'on' : 'off');
      await interaction.editReply({
        embeds: [
          embed('info', 'Automatic moderation').addFields(
            {
              name: `Anti-spam: ${state(antiSpam.enabled)}`,
              value:
                `${antiSpam.maxMessages} messages in ${antiSpam.windowSeconds}s, ${antiSpam.maxDuplicates} repeats, ` +
                `or ${antiSpam.maxMentions} mentions. Invites are ${antiSpam.blockInvites ? 'blocked' : 'allowed'}.\n` +
                `Action: **${antiSpam.action}**${antiSpam.action === 'timeout' ? ` (${antiSpam.timeoutMinutes}m)` : ''}`,
            },
            {
              name: `Raid alerts: ${state(antiRaid.enabled)}`,
              value: `${antiRaid.joins} joins in ${antiRaid.windowSeconds}s`,
            },
            {
              name: `Suspicious joins: ${state(suspiciousJoins.enabled)}`,
              value: `Accounts younger than ${suspiciousJoins.minAccountAgeDays} days, or with earlier cases`,
            },
            {
              name: 'Exceptions',
              value: [
                ...exemptRoleIds.map((id) => `<@&${id}>`),
                ...exemptChannelIds.map((id) => `<#${id}>`),
                'Members who can manage messages',
              ].join(', '),
            },
            {
              name: 'Alerts',
              value: alertChannelId
                ? `<#${alertChannelId}>`
                : 'The default log channel. Set another with /settings alerts',
            },
          ),
        ],
      });
    },
    async spam({ settings }, interaction) {
      const { options } = interaction;
      const values: Partial<AntiSpam> = {
        enabled: options.getBoolean('enabled') ?? undefined,
        action: (options.getString('action') as AntiSpam['action'] | null) ?? undefined,
        maxMessages: options.getInteger('max-messages') ?? undefined,
        windowSeconds: options.getInteger('window') ?? undefined,
        maxDuplicates: options.getInteger('max-repeats') ?? undefined,
        maxMentions: options.getInteger('max-mentions') ?? undefined,
        blockInvites: options.getBoolean('block-invites') ?? undefined,
        timeoutMinutes: options.getInteger('timeout') ?? undefined,
      };
      const given = Object.entries(values).filter(([, value]) => value !== undefined);
      if (given.length === 0) throw new UserError('Give at least one option to change.');
      const updated = await settings.update(
        interaction.guildId,
        interaction.user.id,
        `Anti-spam: ${given.map(([name, value]) => `${name} = ${value}`).join(', ')}`,
        (draft) => Object.assign(draft.moderation.antiSpam, Object.fromEntries(given)),
      );
      await interaction.editReply({
        embeds: [
          success(
            `Anti-spam is ${updated.moderation.antiSpam.enabled ? 'on' : 'off'}`,
            'See /automod status.',
          ),
        ],
      });
    },
    async raid({ settings }, interaction) {
      const { options } = interaction;
      const updated = await settings.update(
        interaction.guildId,
        interaction.user.id,
        'Raid alert rules',
        ({ moderation: { antiRaid } }) => {
          antiRaid.enabled = options.getBoolean('enabled') ?? antiRaid.enabled;
          antiRaid.joins = options.getInteger('joins') ?? antiRaid.joins;
          antiRaid.windowSeconds = options.getInteger('window') ?? antiRaid.windowSeconds;
        },
      );
      const { enabled, joins, windowSeconds } = updated.moderation.antiRaid;
      await interaction.editReply({
        embeds: [
          success(`Raid alerts are ${enabled ? 'on' : 'off'}`, `${joins} joins in ${windowSeconds} seconds`),
        ],
      });
    },
    async 'suspicious-joins'({ settings }, interaction) {
      const { options } = interaction;
      const updated = await settings.update(
        interaction.guildId,
        interaction.user.id,
        'Suspicious join rules',
        ({ moderation: { suspiciousJoins } }) => {
          suspiciousJoins.enabled = options.getBoolean('enabled') ?? suspiciousJoins.enabled;
          suspiciousJoins.minAccountAgeDays =
            options.getInteger('min-account-age') ?? suspiciousJoins.minAccountAgeDays;
        },
      );
      const { enabled, minAccountAgeDays } = updated.moderation.suspiciousJoins;
      await interaction.editReply({
        embeds: [
          success(
            `Suspicious join alerts are ${enabled ? 'on' : 'off'}`,
            `Minimum account age: ${minAccountAgeDays} days`,
          ),
        ],
      });
    },
    async exempt({ settings }, interaction) {
      const role = interaction.options.getRole('role');
      const channel = interaction.options.getChannel('channel');
      if (!role && !channel) throw new UserError('Choose a role or a channel.');
      const updated = await settings.update(
        interaction.guildId,
        interaction.user.id,
        `Anti-spam exception toggled for ${[role, channel].filter(Boolean).join(' and ')}`,
        ({ moderation }) => {
          if (role) moderation.exemptRoleIds = toggled(moderation.exemptRoleIds, role.id);
          if (channel) moderation.exemptChannelIds = toggled(moderation.exemptChannelIds, channel.id);
        },
      );
      const list = [
        ...updated.moderation.exemptRoleIds.map((id) => `<@&${id}>`),
        ...updated.moderation.exemptChannelIds.map((id) => `<#${id}>`),
      ];
      await interaction.editReply({
        embeds: [success('Exceptions updated', list.join(', ') || 'There are no exceptions now.')],
      });
    },
  }),
});
