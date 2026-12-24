import { REST, Routes } from 'discord.js';
import { loadEnv } from '../config/env.js';
import { CommandRegistry } from '../core/registry.js';

/**
 * Registers all commands in every authorized server, replacing what was registered there before.
 * Server commands update at once and exist nowhere else. Leftover global commands are removed.
 */
const env = loadEnv();
const commands = (await CommandRegistry.load()).toJSON();
const rest = new REST().setToken(env.token);

for (const guildId of env.authorizedGuildIds) {
  await rest.put(Routes.applicationGuildCommands(env.clientId, guildId), { body: commands });
  console.log(`Registered ${commands.length} commands in server ${guildId}`);
}
await rest.put(Routes.applicationCommands(env.clientId), { body: [] });
