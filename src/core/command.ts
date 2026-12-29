import type {
  AutocompleteInteraction,
  ChatInputCommandInteraction,
  ContextMenuCommandBuilder,
  AnySelectMenuInteraction,
  ButtonInteraction,
  MessageContextMenuCommandInteraction,
  ModalSubmitInteraction,
  PermissionResolvable,
  SlashCommandBuilder,
  SlashCommandOptionsOnlyBuilder,
  SlashCommandSubcommandsOnlyBuilder,
  UserContextMenuCommandInteraction,
} from 'discord.js';
import type { AppContext } from '../app.js';

export const COMMAND_CATEGORIES = {
  moderation: 'Moderation',
  protection: 'Protection',
  analytics: 'Activity',
  onboarding: 'Onboarding',
  settings: 'Settings',
  privacy: 'Privacy',
  general: 'General',
  owner: 'Bot owner',
} as const;
export type CommandCategory = keyof typeof COMMAND_CATEGORIES;

/** Who may use something. Checked in one place, by the dispatcher. */
export interface AccessRules {
  /** The caller needs all of these in the server. */
  permissions?: PermissionResolvable[];
  /**
   * Count only permissions from roles, for what affects the whole server. Without this, a permission that
   * someone holds in just the current channel is enough.
   */
  serverWide?: boolean;
  /** Only people in OWNER_IDS. */
  ownerOnly?: boolean;
}

interface CommandBase extends AccessRules {
  category: CommandCategory;
  /** The bot needs all of these in the channel. */
  botPermissions?: PermissionResolvable[];
  /** Seconds before the same member can use the command again. Default 3. */
  cooldown?: number;
  /** Acknowledge before running, for commands that can take over 3 seconds. Not possible with modals. */
  defer?: 'private' | 'public';
}

export interface SlashCommand extends CommandBase {
  kind: 'slash';
  data: SlashCommandBuilder | SlashCommandOptionsOnlyBuilder | SlashCommandSubcommandsOnlyBuilder;
  execute(ctx: AppContext, interaction: ChatInputCommandInteraction<'cached'>): Promise<void>;
  /** Returns suggestions. The dispatcher sends at most 25. */
  autocomplete?(
    ctx: AppContext,
    interaction: AutocompleteInteraction<'cached'>,
  ): Promise<Suggestion[]> | Suggestion[];
}

export interface UserCommand extends CommandBase {
  kind: 'user';
  data: ContextMenuCommandBuilder;
  execute(ctx: AppContext, interaction: UserContextMenuCommandInteraction<'cached'>): Promise<void>;
}

export interface MessageCommand extends CommandBase {
  kind: 'message';
  data: ContextMenuCommandBuilder;
  execute(ctx: AppContext, interaction: MessageContextMenuCommandInteraction<'cached'>): Promise<void>;
}

export type Command = SlashCommand | UserCommand | MessageCommand;

export interface Suggestion {
  name: string;
  value: string | number;
}

type Args = string[];
export type ComponentInteraction = ButtonInteraction<'cached'> | AnySelectMenuInteraction<'cached'>;

/** Handles buttons and select menus whose custom id starts with `<id>:`. The rest of the id is `args`. */
export interface ComponentHandler extends AccessRules {
  kind: 'component';
  id: string;
  execute(ctx: AppContext, interaction: ComponentInteraction, args: Args): Promise<void>;
}

/** Handles modals whose custom id starts with `<id>:`. */
export interface ModalHandler extends AccessRules {
  kind: 'modal';
  id: string;
  execute(ctx: AppContext, interaction: ModalSubmitInteraction<'cached'>, args: Args): Promise<void>;
}

export type InteractionHandler = ComponentHandler | ModalHandler;

export const slashCommand = (command: Omit<SlashCommand, 'kind'>): SlashCommand => ({
  kind: 'slash',
  ...command,
});
export const userCommand = (command: Omit<UserCommand, 'kind'>): UserCommand => ({
  kind: 'user',
  ...command,
});
export const messageCommand = (command: Omit<MessageCommand, 'kind'>): MessageCommand => ({
  kind: 'message',
  ...command,
});
export const component = (handler: Omit<ComponentHandler, 'kind'>): ComponentHandler => ({
  kind: 'component',
  ...handler,
});
export const modal = (handler: Omit<ModalHandler, 'kind'>): ModalHandler => ({ kind: 'modal', ...handler });

type SubcommandHandler = (
  ctx: AppContext,
  interaction: ChatInputCommandInteraction<'cached'>,
) => Promise<void>;

/** Builds an `execute` that picks a handler by `subcommand` or `group subcommand`. */
export function subcommands(handlers: Record<string, SubcommandHandler>): SubcommandHandler {
  return async (ctx, interaction) => {
    const name = [interaction.options.getSubcommandGroup(false), interaction.options.getSubcommand()]
      .filter(Boolean)
      .join(' ');
    const handler = handlers[name];
    if (!handler) throw new Error(`/${interaction.commandName} ${name} has no handler`);
    await handler(ctx, interaction);
  };
}
