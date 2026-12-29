import { ChannelType, parseEmoji, SlashCommandBuilder, type SlashCommandIntegerOption } from 'discord.js';
import { slashCommand, subcommands } from '../../../core/command.js';
import { UserError } from '../../../core/errors.js';
import { embed, success } from '../../../core/ui.js';
import { menuOptions } from '../role-menus.js';
import { assertSelfAssignable } from '../role-rules.js';

const menuOption = (option: SlashCommandIntegerOption) =>
  option.setName('menu').setDescription('Which menu').setRequired(true).setAutocomplete(true);

/** Accepts one custom or standard emoji, and rejects plain text that Discord would refuse later. */
function readEmoji(text: string | null): string | null {
  if (!text) return null;
  const emoji = text.trim();
  if (parseEmoji(emoji)?.id || /^\p{RGI_Emoji}$/v.test(emoji)) return emoji;
  throw new UserError('Use a single emoji.');
}

export default slashCommand({
  category: 'onboarding',
  permissions: ['ManageRoles'],
  serverWide: true,
  botPermissions: ['ManageRoles'],
  defer: 'private',
  data: new SlashCommandBuilder()
    .setName('rolemenu')
    .setDescription('Let members choose their own roles')
    .addSubcommand((sub) =>
      sub
        .setName('create')
        .setDescription('Make a new menu')
        .addStringOption((option) =>
          option.setName('title').setDescription('Heading').setMaxLength(100).setRequired(true),
        )
        .addStringOption((option) =>
          option
            .setName('style')
            .setDescription('How members choose')
            .setRequired(true)
            .addChoices({ name: 'Buttons', value: 'buttons' }, { name: 'Dropdown list', value: 'select' }),
        )
        .addStringOption((option) =>
          option.setName('description').setDescription('Text under the heading').setMaxLength(1000),
        )
        .addBooleanOption((option) =>
          option.setName('only-one').setDescription('Members can hold one role from this menu at a time'),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('add')
        .setDescription('Add a role to a menu, or change its label')
        .addIntegerOption(menuOption)
        .addRoleOption((option) => option.setName('role').setDescription('The role').setRequired(true))
        .addStringOption((option) =>
          option.setName('label').setDescription('Role name if left out').setMaxLength(80),
        )
        .addStringOption((option) => option.setName('emoji').setDescription('Shown before the label')),
    )
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription('Take a role off a menu')
        .addIntegerOption(menuOption)
        .addRoleOption((option) => option.setName('role').setDescription('The role').setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('post')
        .setDescription('Post a menu, or update it after a change')
        .addIntegerOption(menuOption)
        .addChannelOption((option) =>
          option
            .setName('channel')
            .setDescription('Where. The current place if left out')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
        ),
    )
    .addSubcommand((sub) =>
      sub.setName('delete').setDescription('Delete a menu and its post').addIntegerOption(menuOption),
    )
    .addSubcommand((sub) => sub.setName('list').setDescription('Show all menus')),
  async autocomplete({ roleMenus }, interaction) {
    const typed = String(interaction.options.getFocused()).toLowerCase();
    return (await roleMenus.list(interaction.guildId))
      .map((menu) => ({ name: `#${menu.id} ${menu.title}`, value: menu.id }))
      .filter(({ name }) => name.toLowerCase().includes(typed));
  },
  execute: subcommands({
    async create({ roleMenus }, interaction) {
      const { options, guildId } = interaction;
      const menu = await roleMenus.create({
        guildId,
        title: options.getString('title', true),
        description: options.getString('description') ?? '',
        style: options.getString('style', true),
        exclusive: options.getBoolean('only-one') ?? false,
      });
      await interaction.editReply({
        embeds: [
          success(`Menu #${menu.id} created`, 'Add roles with /rolemenu add, then use /rolemenu post.'),
        ],
      });
    },
    async add({ roleMenus }, interaction) {
      const { options, guild } = interaction;
      const menu = await roleMenus.get(guild.id, options.getInteger('menu', true));
      const role = options.getRole('role', true);
      assertSelfAssignable(guild, role, interaction.member);
      const entry = {
        roleId: role.id,
        label: options.getString('label') ?? role.name.slice(0, 80),
        emoji: readEmoji(options.getString('emoji')),
      };
      const others = menuOptions(menu);
      const index = others.findIndex(({ roleId }) => roleId === role.id);
      if (index === -1) others.push(entry);
      else others[index] = entry;
      await roleMenus.setOptions(menu, others);
      await interaction.editReply({
        embeds: [success(`${entry.label} is on menu #${menu.id}`, 'Use /rolemenu post to show the change.')],
      });
    },
    async remove({ roleMenus }, interaction) {
      const menu = await roleMenus.get(interaction.guildId, interaction.options.getInteger('menu', true));
      const role = interaction.options.getRole('role', true);
      const remaining = menuOptions(menu).filter(({ roleId }) => roleId !== role.id);
      if (remaining.length === menuOptions(menu).length)
        throw new UserError('That role is not on this menu.');
      await roleMenus.setOptions(menu, remaining);
      await interaction.editReply({
        embeds: [success(`Removed from menu #${menu.id}`, 'Use /rolemenu post to show the change.')],
      });
    },
    async post({ roleMenus }, interaction) {
      const menu = await roleMenus.get(interaction.guildId, interaction.options.getInteger('menu', true));
      const channelId = interaction.options.getChannel('channel')?.id ?? menu.channelId;
      if (!channelId) throw new UserError('Choose a channel.');
      await roleMenus.publish(interaction.guild, menu, channelId);
      await interaction.editReply({ embeds: [success('Role menu posted', `<#${channelId}>`)] });
    },
    async delete({ roleMenus }, interaction) {
      const menu = await roleMenus.get(interaction.guildId, interaction.options.getInteger('menu', true));
      await roleMenus.delete(interaction.guild, menu);
      await interaction.editReply({
        embeds: [success(`Menu #${menu.id} deleted`, 'Members keep their roles.')],
      });
    },
    async list({ roleMenus }, interaction) {
      const menus = await roleMenus.list(interaction.guildId);
      const lines = menus.map((menu) => {
        const roles = menuOptions(menu).map(({ roleId }) => `<@&${roleId}>`);
        const place = menu.channelId ? `posted in <#${menu.channelId}>` : 'not posted';
        return `**#${menu.id} ${menu.title}** (${menu.style}, ${place})\n${roles.join(' ') || 'no roles yet'}`;
      });
      await interaction.editReply({
        embeds: [embed('info', 'Role menus', lines.join('\n\n') || 'There are none yet.')],
      });
    },
  }),
});
