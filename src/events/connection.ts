import { gatewayEvent } from '../core/event.js';

export default [
  gatewayEvent('clientReady', ({ logger, observation, presence }, client) => {
    logger.info({ user: client.user.tag, servers: client.guilds.cache.size }, 'Connected to Discord');
    presence.apply();
    for (const guild of client.guilds.cache.values()) if (guild.available) observation.startWatching(guild);
  }),
  gatewayEvent('guildAvailable', ({ client, observation }, guild) => {
    // During the first connection the client is not ready yet, and `clientReady` covers every server.
    if (client.isReady()) observation.startWatching(guild);
  }),
  gatewayEvent('guildCreate', ({ observation }, guild) => observation.startWatching(guild)),
  gatewayEvent('guildUnavailable', ({ observation }, guild) => observation.serverUnavailable(guild.id)),
  gatewayEvent('guildDelete', ({ observation }, guild) => observation.serverUnavailable(guild.id)),
  gatewayEvent('shardReconnecting', ({ logger, observation }) => {
    logger.warn('Lost the connection to Discord, reconnecting');
    observation.connectionLost();
  }),
  // Only sent when reconnecting is pointless, for example after the token was reset.
  gatewayEvent('shardDisconnect', ({ logger, observation, requestShutdown }, { code }) => {
    observation.connectionLost();
    logger.fatal({ code }, 'Discord closed the connection for good');
    requestShutdown('disconnected');
  }),
  gatewayEvent('shardResume', ({ logger, observation }, _shard, replayed) => {
    logger.info({ replayed }, 'Reconnected without losing events');
    observation.connectionResumed();
  }),
  gatewayEvent('error', ({ errors }, error) => errors.report('client', error)),
  gatewayEvent('shardError', ({ errors }, error) => errors.report('gateway', error)),
  gatewayEvent('warn', ({ logger }, message) => logger.warn(message)),
];
