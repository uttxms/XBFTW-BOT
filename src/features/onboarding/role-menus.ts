import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  type BaseMessageOptions,
  type Guild,
  type GuildMember,
} from 'discord.js';
import { z } from 'zod';
import type { Database } from '../../core/database.js';
import { UserError } from '../../core/errors.js';
import { embed } from '../../core/ui.js';
import type { RoleMenu } from '../../generated/prisma/client.js';
import type { OnboardingService } from './onboarding-service.js';
import { assertSelfAssignable } from './role-rules.js';

export const MAX_MENU_ROLES = 25;
const menuOption = z.object({ roleId: z.string(), label: z.string(), emoji: z.string().nullable() });
export type MenuOption = z.infer<typeof menuOption>;
export const menuOptions = (menu: Pick<RoleMenu, 'options'>): MenuOption[] =>
  z.array(menuOption).parse(menu.options);

/** Which roles to add and remove, given what the member picked. */
export function resolveSelection(
  offered: string[],
  held: ReadonlySet<string>,
  picked: string[],
  mode: { toggle: boolean; exclusive: boolean },
): { add: string[]; remove: string[] } {
  const valid = picked.filter((id) => offered.includes(id));
  const wanted = mode.toggle ? valid.filter((id) => !held.has(id)) : valid;
  const unwanted = offered.filter((id) =>
    mode.toggle
      ? (valid.includes(id) && held.has(id)) || (mode.exclusive && wanted.length > 0 && !wanted.includes(id))
      : !valid.includes(id),
  );
  return {
    add: wanted.filter((id) => !held.has(id)),
    remove: unwanted.filter((id) => held.has(id)),
  };
}

export class RoleMenuService {
  constructor(
    private readonly db: Database,
    private readonly onboarding: OnboardingService,
  ) {}

  async list(guildId: string): Promise<RoleMenu[]> {
    return this.db.roleMenu.findMany({ where: { guildId }, orderBy: { id: 'asc' } });
  }

  async get(guildId: string, id: number): Promise<RoleMenu> {
    const menu = await this.db.roleMenu.findFirst({ where: { id, guildId } });
    if (!menu) throw new UserError('That role menu does not exist.');
    return menu;
  }

  async create(data: {
    guildId: string;
    title: string;
    description: string;
    style: string;
    exclusive: boolean;
  }): Promise<RoleMenu> {
    return this.db.roleMenu.create({ data });
  }

  async setOptions(menu: RoleMenu, options: MenuOption[]): Promise<RoleMenu> {
    if (options.length > MAX_MENU_ROLES) throw new UserError(`A menu holds up to ${MAX_MENU_ROLES} roles.`);
    return this.db.roleMenu.update({ where: { id: menu.id }, data: { options } });
  }

  /** Posts the menu, or updates the post when it is in that channel already. */
  async publish(guild: Guild, menu: RoleMenu, channelId: string): Promise<void> {
    const channel = guild.channels.cache.get(channelId);
    if (!channel?.isSendable()) throw new UserError('I cannot write in that channel.');
    const payload = this.render(menu);
    if (menu.channelId === channelId && menu.messageId) {
      const existing = await channel.messages.fetch(menu.messageId).catch(() => null);
      if (existing) {
        await existing.edit(payload);
        return;
      }
    }
    const message = await channel.send(payload);
    await this.removePost(guild, menu);
    await this.db.roleMenu.update({ where: { id: menu.id }, data: { channelId, messageId: message.id } });
  }

  async delete(guild: Guild, menu: RoleMenu): Promise<void> {
    await this.removePost(guild, menu);
    await this.db.roleMenu.delete({ where: { id: menu.id } });
  }

  async choose(member: GuildMember, menuId: number, picked: string[], toggle: boolean) {
    const menu = await this.get(member.guild.id, menuId);
    const offered = menuOptions(menu)
      .map((option) => option.roleId)
      .filter((id) => member.guild.roles.cache.has(id));
    const { add, remove } = resolveSelection(offered, new Set(member.roles.cache.keys()), picked, {
      toggle,
      exclusive: menu.exclusive,
    });
    // Checked again on use, because a role can gain permissions after it was added to the menu.
    for (const id of add) assertSelfAssignable(member.guild, member.guild.roles.cache.get(id)!);
    // One request per role. discord.js turns a list into "set all roles" from its own copy of the member,
    // which is a moment behind and would bring back a role that was just removed.
    for (const id of remove) await member.roles.remove(id, `Role menu ${menu.title}`);
    for (const id of add) await member.roles.add(id, `Role menu ${menu.title}`);
    if (add.length > 0) await this.onboarding.rolesSelected(member);
    return { add, remove };
  }

  private async removePost(guild: Guild, menu: RoleMenu): Promise<void> {
    if (!menu.channelId || !menu.messageId) return;
    const channel = guild.channels.cache.get(menu.channelId);
    // The post may have been deleted by hand, which is the wanted result anyway.
    if (channel?.isTextBased()) await channel.messages.delete(menu.messageId).catch(() => undefined);
  }

  private render(menu: RoleMenu): BaseMessageOptions {
    const options = menuOptions(menu);
    if (options.length === 0) throw new UserError('Add at least one role to the menu first.');
    const embeds = [embed('info', menu.title, menu.description || undefined)];
    if (menu.style === 'select') {
      const select = new StringSelectMenuBuilder()
        .setCustomId(`role-select:${menu.id}`)
        .setPlaceholder('Choose your roles')
        .setMinValues(0)
        .setMaxValues(menu.exclusive ? 1 : options.length)
        .addOptions(
          options.map(({ roleId, label, emoji }) => ({ value: roleId, label, ...(emoji && { emoji }) })),
        );
      return { embeds, components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)] };
    }
    const rows: ActionRowBuilder<ButtonBuilder>[] = [];
    for (let start = 0; start < options.length; start += 5) {
      const buttons = options.slice(start, start + 5).map(({ roleId, label, emoji }) => {
        const button = new ButtonBuilder()
          .setCustomId(`role-toggle:${menu.id}:${roleId}`)
          .setLabel(label)
          .setStyle(ButtonStyle.Secondary);
        return emoji ? button.setEmoji(emoji) : button;
      });
      rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(buttons));
    }
    return { embeds, components: rows };
  }
}
