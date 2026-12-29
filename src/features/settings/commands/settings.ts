import { ChannelType, SlashCommandBuilder, type Guild } from 'discord.js';
import { LOG_CATEGORIES, QUIET_CATEGORIES, type LogCategory } from '../../../config/settings.js';
import { slashCommand, subcommands } from '../../../core/command.js';
import { UserError } from '../../../core/errors.js';
import { isTimeZone } from '../../../core/time.js';
import { embed, success } from '../../../core/ui.js';
import { ANNOUNCE_HOUR } from '../../birthdays/birthday-service.js';
import { toggled } from '../../moderation/commands/automod.js';

function assertCanPost(guild: Guild, channelId: string): void {
  const channel = guild.channels.cache.get(channelId);
  if (!channel?.permissionsFor(guild.client.user)?.has(['ViewChannel', 'SendMessages', 'EmbedLinks'])) {
    throw new UserError(`I need to view, write and embed links in <#${channelId}>.`);
  }
}

const categories = LOG_CATEGORIES.map((name) => ({ name, value: name }));
const days = (count: number): string => (count === 0 ? 'forever' : `${count} days`);

export default slashCommand({
  category: 'settings',
  permissions: ['ManageGuild'],
  defer: 'private',
  data: new SlashCommandBuilder()
    .setName('settings')
    .setDescription('Change how the bot works in this server')
    .addSubcommand((sub) => sub.setName('view').setDescription('Show all settings'))
    .addSubcommand((sub) =>
      sub
        .setName('log-channel')
        .setDescription('Choose where events are posted. Only for the bot owner')
        .addChannelOption((option) =>
          option
            .setName('channel')
            .setDescription('Leave out to stop posting')
            .addChannelTypes(ChannelType.GuildText, ChannelType.PrivateThread, ChannelType.PublicThread),
        )
        .addStringOption((option) =>
          option
            .setName('category')
            .setDescription('Only this kind of event')
            .addChoices(...categories),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('recording')
        .setDescription('Turn recording of a category on or off')
        .addStringOption((option) =>
          option
            .setName('category')
            .setDescription('Kind of event')
            .setRequired(true)
            .addChoices(...categories),
        )
        .addBooleanOption((option) =>
          option.setName('enabled').setDescription('Record it?').setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('content')
        .setDescription('Choose how message content is handled')
        .addBooleanOption((option) => option.setName('store').setDescription('Store the text of messages'))
        .addBooleanOption((option) =>
          option
            .setName('show-in-log-channel')
            .setDescription('Quote edited and deleted messages there. Only the bot owner can turn it on'),
        )
        .addChannelOption((option) =>
          option
            .setName('exclude')
            .setDescription('Never store content from this channel or category. Again to undo')
            .addChannelTypes(
              ChannelType.GuildText,
              ChannelType.GuildAnnouncement,
              ChannelType.GuildVoice,
              ChannelType.GuildStageVoice,
              ChannelType.GuildForum,
              ChannelType.GuildMedia,
              ChannelType.GuildCategory,
            ),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('retention')
        .setDescription('Set how long data is kept. 0 means forever')
        .addIntegerOption((option) =>
          option.setName('content-days').setDescription('Message text').setMinValue(0).setMaxValue(3650),
        )
        .addIntegerOption((option) =>
          option
            .setName('event-days')
            .setDescription('Event log and sessions')
            .setMinValue(0)
            .setMaxValue(3650),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('timezone')
        .setDescription('Set when a day starts. Days already counted do not change')
        .addStringOption((option) =>
          option
            .setName('zone')
            .setDescription('For example America/Toronto')
            .setRequired(true)
            .setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('alerts')
        .setDescription('Choose where moderation alerts go')
        .addChannelOption((option) =>
          option
            .setName('channel')
            .setDescription('Leave out to use the default log channel')
            .addChannelTypes(ChannelType.GuildText),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('jellyfin-arrivals')
        .setDescription('Choose where new films and episodes are announced')
        .addChannelOption((option) =>
          option
            .setName('channel')
            .setDescription('Leave out to stop announcing')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('birthdays')
        .setDescription('Choose where birthdays are announced')
        .addChannelOption((option) =>
          option
            .setName('channel')
            .setDescription('Leave out to stop announcing')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('direct-messages')
        .setDescription('Tell members by direct message when they are moderated')
        .addBooleanOption((option) =>
          option.setName('enabled').setDescription('Send them?').setRequired(true),
        ),
    ),
  autocomplete(_ctx, interaction) {
    const typed = interaction.options.getFocused().toLowerCase().replaceAll(' ', '_');
    return ['UTC', ...Intl.supportedValuesOf('timeZone')]
      .filter((zone) => zone.toLowerCase().includes(typed))
      .map((zone) => ({ name: zone, value: zone }));
  },
  execute: subcommands({
    async view({ settings }, interaction) {
      const { timezone, logging, moderation, onboarding, jellyfin, birthdays, privacy } = settings.get(
        interaction.guildId,
      );
      const channel = (id: string | null) => (id ? `<#${id}>` : 'not set');
      const own = Object.entries(logging.channels).map(([name, id]) => `${name}: <#${id}>`);
      await interaction.editReply({
        embeds: [
          embed('info', 'Settings').addFields(
            {
              name: 'Recording',
              value: LOG_CATEGORIES.map(
                (name) => `${logging.disabledCategories.includes(name) ? '🔴' : '🟢'} ${name}`,
              ).join('\n'),
              inline: true,
            },
            {
              name: 'Log channels',
              value: [`default: ${channel(logging.defaultChannelId)}`, ...own].join('\n'),
              inline: true,
            },
            {
              name: 'Message content',
              value:
                `${logging.storeContent ? 'Stored' : 'Not stored'}, kept ${days(logging.contentRetentionDays)}\n` +
                `Excluded: ${logging.contentExclusions.map((id) => `<#${id}>`).join(' ') || 'nothing'}`,
            },
            { name: 'Events and sessions', value: `Kept ${days(logging.eventRetentionDays)}`, inline: true },
            { name: 'Time zone', value: timezone, inline: true },
            {
              name: 'Moderation',
              value:
                `Alerts: ${channel(moderation.alertChannelId ?? logging.defaultChannelId)}\n` +
                `Direct messages: ${moderation.dmTargets ? 'on' : 'off'}\nMore in /automod status and /escalation list`,
            },
            {
              name: 'Onboarding',
              value: `Welcome: ${channel(onboarding.welcomeChannelId)}\nGoodbye: ${channel(onboarding.goodbyeChannelId)}\nVerification: ${onboarding.verification.enabled ? 'on' : 'off'}`,
              inline: true,
            },
            { name: 'Jellyfin arrivals', value: channel(jellyfin.arrivalsChannelId), inline: true },
            { name: 'Birthdays', value: channel(birthdays.channelId), inline: true },
            {
              name: 'Privacy notice',
              value: channel(privacy.noticeChannelId),
              inline: true,
            },
          ),
        ],
      });
    },
    async 'log-channel'({ access, settings }, interaction) {
      // Log posts quote messages from every channel, also from those that the caller cannot see.
      if (!access.isOwner(interaction.user.id)) {
        throw new UserError('Only the bot owner can change log channels.');
      }
      const category = interaction.options.getString('category') as LogCategory | null;
      const chosen = interaction.options.getChannel('channel');
      if (chosen) assertCanPost(interaction.guild, chosen.id);
      await settings.update(
        interaction.guildId,
        interaction.user.id,
        `Log channel for ${category ?? 'everything'}: ${chosen ? `<#${chosen.id}>` : 'none'}`,
        ({ logging }) => {
          if (!category) logging.defaultChannelId = chosen?.id ?? null;
          else if (chosen) logging.channels[category] = chosen.id;
          else delete logging.channels[category];
        },
      );
      const quiet = [...QUIET_CATEGORIES].join(', ');
      await interaction.editReply({
        embeds: [
          success(
            'Log channel updated',
            category
              ? undefined
              : `Events are posted there, except ${quiet}. Those are recorded, but only posted once they get a channel of their own.`,
          ),
        ],
      });
    },
    async recording({ settings }, interaction) {
      const category = interaction.options.getString('category', true) as LogCategory;
      const enabled = interaction.options.getBoolean('enabled', true);
      await settings.update(
        interaction.guildId,
        interaction.user.id,
        `Recording of ${category} turned ${enabled ? 'on' : 'off'}`,
        ({ logging }) => {
          const others = logging.disabledCategories.filter((name) => name !== category);
          logging.disabledCategories = enabled ? others : [...others, category];
        },
      );
      await interaction.editReply({
        embeds: [
          success(
            `Recording ${category} is ${enabled ? 'on' : 'off'}`,
            enabled ? undefined : 'Data that is stored already stays until its retention ends.',
          ),
        ],
      });
    },
    async content({ access, settings }, interaction) {
      const store = interaction.options.getBoolean('store');
      const show = interaction.options.getBoolean('show-in-log-channel');
      const exclude = interaction.options.getChannel('exclude');
      if (store === null && show === null && !exclude)
        throw new UserError('Give at least one option to change.');
      if (show && !access.isOwner(interaction.user.id)) {
        throw new UserError('Only the bot owner can turn on quoting in the log channel.');
      }
      const { logging } = await settings.update(
        interaction.guildId,
        interaction.user.id,
        'Message content handling',
        (draft) => {
          draft.logging.storeContent = store ?? draft.logging.storeContent;
          draft.logging.showContentInChannel = show ?? draft.logging.showContentInChannel;
          if (exclude) {
            draft.logging.contentExclusions = toggled(draft.logging.contentExclusions, exclude.id);
          }
        },
      );
      await interaction.editReply({
        embeds: [
          success(
            'Message content settings updated',
            [
              `Stored: ${logging.storeContent ? 'yes' : 'no'}`,
              `Quoted in the log channel: ${logging.showContentInChannel ? 'yes' : 'no'}`,
              `Excluded: ${logging.contentExclusions.map((id) => `<#${id}>`).join(' ') || 'nothing'}`,
              'This applies to new messages. Use /data to delete what is stored.',
            ].join('\n'),
          ),
        ],
      });
    },
    async retention({ settings }, interaction) {
      const content = interaction.options.getInteger('content-days');
      const events = interaction.options.getInteger('event-days');
      if (content === null && events === null) throw new UserError('Give at least one option to change.');
      const { logging } = await settings.update(
        interaction.guildId,
        interaction.user.id,
        `Retention: ${[content !== null && `content ${days(content)}`, events !== null && `events ${days(events)}`].filter(Boolean).join(', ')}`,
        (draft) => {
          draft.logging.contentRetentionDays = content ?? draft.logging.contentRetentionDays;
          draft.logging.eventRetentionDays = events ?? draft.logging.eventRetentionDays;
        },
      );
      await interaction.editReply({
        embeds: [
          success(
            'Retention updated',
            `Message content: ${days(logging.contentRetentionDays)}\nEvents and sessions: ${days(logging.eventRetentionDays)}\n` +
              'Older data is deleted within the hour. Daily totals are kept.',
          ),
        ],
      });
    },
    async timezone({ settings }, interaction) {
      const zone = interaction.options.getString('zone', true);
      if (!isTimeZone(zone)) throw new UserError('Pick a time zone from the list.');
      await settings.update(interaction.guildId, interaction.user.id, `Time zone: ${zone}`, (draft) => {
        draft.timezone = zone;
      });
      await interaction.editReply({
        embeds: [success('Time zone updated', `Days now start at midnight in ${zone}.`)],
      });
    },
    async alerts({ settings }, interaction) {
      const channel = interaction.options.getChannel('channel');
      await settings.update(
        interaction.guildId,
        interaction.user.id,
        `Alert channel: ${channel ? `<#${channel.id}>` : 'default'}`,
        ({ moderation }) => {
          moderation.alertChannelId = channel?.id ?? null;
        },
      );
      await interaction.editReply({
        embeds: [success('Alert channel updated', channel ? `<#${channel.id}>` : 'The default log channel')],
      });
    },
    async 'jellyfin-arrivals'({ integrations, settings }, interaction) {
      const channel = interaction.options.getChannel('channel');
      if (channel) {
        if (!integrations.jellyfin) {
          throw new UserError('Jellyfin is not set up. The bot owner has to add `JELLYFIN_URL`.');
        }
        assertCanPost(interaction.guild, channel.id);
      }
      await settings.update(
        interaction.guildId,
        interaction.user.id,
        `Jellyfin arrivals: ${channel ? `<#${channel.id}>` : 'off'}`,
        ({ jellyfin }) => {
          jellyfin.arrivalsChannelId = channel?.id ?? null;
        },
      );
      await interaction.editReply({
        embeds: [
          success(
            channel ? 'New arrivals will be announced' : 'New arrivals are no longer announced',
            channel ? `<#${channel.id}>` : undefined,
          ),
        ],
      });
    },
    async birthdays({ settings }, interaction) {
      const channel = interaction.options.getChannel('channel');
      if (channel) assertCanPost(interaction.guild, channel.id);
      const { timezone } = await settings.update(
        interaction.guildId,
        interaction.user.id,
        `Birthdays: ${channel ? `<#${channel.id}>` : 'off'}`,
        ({ birthdays }) => {
          birthdays.channelId = channel?.id ?? null;
        },
      );
      await interaction.editReply({
        embeds: [
          success(
            channel ? 'Birthdays will be announced' : 'Birthdays are no longer announced',
            channel
              ? `In <#${channel.id}> at ${ANNOUNCE_HOUR}:00, ${timezone} time. Change the zone with \`/settings timezone\`.`
              : undefined,
          ),
        ],
      });
    },
    async 'direct-messages'({ settings }, interaction) {
      const enabled = interaction.options.getBoolean('enabled', true);
      await settings.update(
        interaction.guildId,
        interaction.user.id,
        `Direct messages about moderation: ${enabled ? 'on' : 'off'}`,
        ({ moderation }) => {
          moderation.dmTargets = enabled;
        },
      );
      await interaction.editReply({ embeds: [success(`Direct messages are ${enabled ? 'on' : 'off'}`)] });
    },
  }),
});
