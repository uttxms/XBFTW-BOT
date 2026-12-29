import type { ChannelType, ChatInputCommandInteraction, GuildChannel } from 'discord.js';
import { assertAllowedIn } from '../../core/access.js';
import { UserError } from '../../core/errors.js';
import { LOCKABLE_CHANNELS } from './lock-service.js';

/** The chosen channel, or the one the command was used in. The caller must be able to manage it. */
export function lockableChannel(interaction: ChatInputCommandInteraction<'cached'>): GuildChannel {
  const id = interaction.options.getChannel('channel')?.id ?? interaction.channelId;
  const channel = interaction.guild.channels.cache.get(id);
  if (
    !channel ||
    channel.isThread() ||
    !(LOCKABLE_CHANNELS as readonly ChannelType[]).includes(channel.type)
  ) {
    throw new UserError('Choose a text, voice, stage or forum channel. Threads follow their parent channel.');
  }
  assertAllowedIn(channel, interaction.member, ['ViewChannel', 'ManageChannels']);
  return channel;
}
