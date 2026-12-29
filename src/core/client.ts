import {
  Client,
  GatewayIntentBits,
  Options,
  Partials,
  type ClientOptions,
  type PermissionsString,
} from 'discord.js';

/** Everything Discord offers bots about a server, except typing indicators. No direct messages. */
export const INTENTS = [
  GatewayIntentBits.Guilds,
  GatewayIntentBits.GuildMembers,
  GatewayIntentBits.GuildModeration,
  GatewayIntentBits.GuildExpressions,
  GatewayIntentBits.GuildIntegrations,
  GatewayIntentBits.GuildWebhooks,
  GatewayIntentBits.GuildInvites,
  GatewayIntentBits.GuildVoiceStates,
  GatewayIntentBits.GuildPresences,
  GatewayIntentBits.GuildMessages,
  GatewayIntentBits.GuildMessageReactions,
  GatewayIntentBits.GuildMessagePolls,
  GatewayIntentBits.GuildScheduledEvents,
  GatewayIntentBits.AutoModerationConfiguration,
  GatewayIntentBits.AutoModerationExecution,
  GatewayIntentBits.MessageContent,
];

/** What the bot asks for when it is invited. The README has a link with the same list. */
export const BOT_PERMISSIONS: PermissionsString[] = [
  'ViewChannel',
  'SendMessages',
  'SendMessagesInThreads',
  'EmbedLinks',
  'AttachFiles',
  'ReadMessageHistory',
  'ViewAuditLog',
  'ManageRoles',
  'ManageChannels',
  'KickMembers',
  'BanMembers',
  'ModerateMembers',
  'ManageMessages',
  'PinMessages',
  // Without these two, Discord leaves out webhook and invite events.
  'ManageWebhooks',
  'ManageGuild',
  // A bot can only lock what it is allowed to do itself.
  'AddReactions',
  'CreatePublicThreads',
  'CreatePrivateThreads',
  'Connect',
  'Speak',
];

export function createClient(overrides: Partial<ClientOptions> = {}): Client {
  return new Client({
    intents: INTENTS,
    // Partials deliver events about messages, members and reactions from before the bot started.
    partials: [
      Partials.Message,
      Partials.Reaction,
      Partials.User,
      Partials.GuildMember,
      Partials.ThreadMember,
      Partials.GuildScheduledEvent,
      Partials.SoundboardSound,
      Partials.Poll,
      Partials.PollAnswer,
    ],
    makeCache: Options.cacheWithLimits({ ...Options.DefaultMakeCacheSettings, MessageManager: 500 }),
    sweepers: { ...Options.DefaultSweeperSettings, messages: { interval: 3_600, lifetime: 86_400 } },
    // Nothing pings unless a message asks for it. Log posts quote names and text written by members.
    allowedMentions: { parse: [], repliedUser: false },
    // discord.js queues requests and waits out rate limits. These cover slow or failing responses.
    rest: { timeout: 20_000, retries: 3 },
    ...overrides,
  });
}
