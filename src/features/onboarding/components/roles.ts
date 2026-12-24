import { MessageFlags } from 'discord.js';
import { component, type ComponentInteraction } from '../../../core/command.js';
import type { AppContext } from '../../../app.js';
import { success } from '../../../core/ui.js';

async function choose(
  { roleMenus }: AppContext,
  interaction: ComponentInteraction,
  menuId: number,
  picked: string[],
  toggle: boolean,
): Promise<void> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const { add, remove } = await roleMenus.choose(interaction.member, menuId, picked, toggle);
  const list = (ids: string[]) => ids.map((id) => `<@&${id}>`).join(' ');
  const lines = [
    ...(add.length > 0 ? [`Added: ${list(add)}`] : []),
    ...(remove.length > 0 ? [`Removed: ${list(remove)}`] : []),
  ];
  await interaction.editReply({
    embeds: [success('Your roles are up to date', lines.join('\n') || 'Nothing changed.')],
  });
}

export default [
  component({
    id: 'role-toggle',
    execute: (ctx, interaction, [menuId, roleId = '']) =>
      choose(ctx, interaction, Number(menuId), [roleId], true),
  }),
  component({
    id: 'role-select',
    execute: (ctx, interaction, [menuId]) =>
      choose(
        ctx,
        interaction,
        Number(menuId),
        interaction.isStringSelectMenu() ? interaction.values : [],
        false,
      ),
  }),
];
