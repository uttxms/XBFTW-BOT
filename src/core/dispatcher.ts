import {
  DiscordAPIError,
  MessageFlags,
  RESTJSONErrorCodes,
  type AutocompleteInteraction,
  type Interaction,
  type RepliableInteraction,
} from 'discord.js';
import type { AppContext } from '../app.js';
import { listPermissions, missingPermissions } from './access.js';
import type { AccessRules, Command } from './command.js';
import { Cooldowns } from './cooldowns.js';
import { UserError } from './errors.js';
import { failure, LOCAL_COMPONENT, respond, truncate } from './ui.js';

/** Routes every interaction and applies access rules, cooldowns, error handling and usage records. */
export class Dispatcher {
  private readonly cooldowns = new Cooldowns();
  private readonly active = new Set<Promise<void>>();

  constructor(private readonly ctx: AppContext) {}

  async dispatch(interaction: Interaction): Promise<void> {
    const run = this.route(interaction).finally(() => this.active.delete(run));
    this.active.add(run);
    await run;
  }

  /** Waits a limited time for commands that are still running. */
  async settle(timeoutMs = 5_000): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.all(this.active),
      new Promise((resolve) => (timer = setTimeout(resolve, timeoutMs))),
    ]);
    clearTimeout(timer);
  }

  private async route(interaction: Interaction): Promise<void> {
    if (!interaction.inCachedGuild() || !this.ctx.policy.isAuthorized(interaction.guildId)) return;

    if (interaction.isAutocomplete()) return this.autocomplete(interaction);

    if (interaction.isCommand()) {
      const command = this.ctx.registry.command(interaction.commandName);
      if (command) await this.runCommand(command, interaction);
      return;
    }

    if (!interaction.isButton() && !interaction.isAnySelectMenu() && !interaction.isModalSubmit()) return;
    const [id = '', ...args] = interaction.customId.split(':');
    if (id === LOCAL_COMPONENT) return;
    const handler = this.ctx.registry.handler(interaction.isModalSubmit() ? 'modal' : 'component', id);
    await this.guard(interaction, `component:${id}`, async () => {
      if (!handler) throw new UserError('This button or form is no longer in use.');
      this.checkAccess(handler, interaction);
      if (handler.kind === 'modal' && interaction.isModalSubmit()) {
        await handler.execute(this.ctx, interaction, args);
      } else if (handler.kind === 'component' && !interaction.isModalSubmit()) {
        await handler.execute(this.ctx, interaction, args);
      }
    });
  }

  private async runCommand(
    command: Command,
    interaction: Extract<Interaction<'cached'>, { commandName: string }> & RepliableInteraction<'cached'>,
  ): Promise<void> {
    const startedAt = Date.now();
    const outcome = await this.guard(interaction, `command:${command.data.name}`, async () => {
      this.checkAccess(command, interaction);
      const missing = missingPermissions(command.botPermissions, interaction.appPermissions);
      if (missing.length > 0) throw new UserError(`I need ${listPermissions(missing)} here to do that.`);
      const wait = this.cooldowns.take(
        `${interaction.guildId}:${interaction.user.id}:${command.data.name}`,
        command.cooldown ?? 3,
      );
      if (wait > 0) throw new UserError(`Please wait ${wait} more second${wait === 1 ? '' : 's'}.`);

      if (command.defer) {
        await interaction.deferReply(command.defer === 'private' ? { flags: MessageFlags.Ephemeral } : {});
      }
      if (command.kind === 'slash' && interaction.isChatInputCommand()) {
        await command.execute(this.ctx, interaction);
      } else if (command.kind === 'user' && interaction.isUserContextMenuCommand()) {
        await command.execute(this.ctx, interaction);
      } else if (command.kind === 'message' && interaction.isMessageContextMenuCommand()) {
        await command.execute(this.ctx, interaction);
      }
    });

    const subcommand = interaction.isChatInputCommand()
      ? [interaction.options.getSubcommandGroup(false), interaction.options.getSubcommand(false)]
          .filter(Boolean)
          .join(' ')
      : '';
    this.ctx.pipeline.publish({
      type: 'command.use',
      id: interaction.id,
      guildId: interaction.guildId,
      userId: interaction.user.id,
      actorId: interaction.user.id,
      channelId: interaction.channelId,
      occurredAt: interaction.createdAt,
      data: {
        command: [command.data.name, subcommand].filter(Boolean).join(' '),
        outcome,
        durationMs: Date.now() - startedAt,
      },
      live: { user: interaction.user },
    });
  }

  private checkAccess(rules: AccessRules, interaction: RepliableInteraction<'cached'>): void {
    const refusal = this.ctx.access.refusal(rules, interaction.user.id, heldPermissions(rules, interaction));
    if (refusal) throw new UserError(refusal);
  }

  private async guard(
    interaction: RepliableInteraction<'cached'>,
    source: string,
    action: () => Promise<void>,
  ): Promise<'ok' | 'refused' | 'failed'> {
    try {
      await action();
      return 'ok';
    } catch (error) {
      const message = explain(error);
      if (!message) this.ctx.errors.report(source, error, interaction.guildId);
      try {
        await respond(interaction, {
          embeds: [failure(message ?? 'Something went wrong on my side. The error was recorded.')],
          components: [],
        });
      } catch (replyError) {
        // The interaction expired or was deleted, so there is nobody left to tell.
        this.ctx.logger.warn({ err: replyError, source }, 'Could not send an error reply');
      }
      return message ? 'refused' : 'failed';
    }
  }

  private async autocomplete(interaction: AutocompleteInteraction<'cached'>): Promise<void> {
    const command = this.ctx.registry.command(interaction.commandName);
    try {
      const allowed =
        command?.kind === 'slash' &&
        !this.ctx.access.refusal(command, interaction.user.id, heldPermissions(command, interaction));
      const suggestions = allowed ? ((await command.autocomplete?.(this.ctx, interaction)) ?? []) : [];
      await interaction.respond(
        suggestions.slice(0, 25).map(({ name, value }) => ({ name: truncate(name, 100), value })),
      );
    } catch (error) {
      this.ctx.logger.warn({ err: error, command: interaction.commandName }, 'Autocomplete failed');
    }
  }
}

/** Discord reports permissions for the channel an interaction comes from, with that channel's exceptions. */
const heldPermissions = (rules: AccessRules, interaction: Interaction<'cached'>) =>
  rules.serverWide ? interaction.member.permissions : interaction.memberPermissions;

/** Turns expected failures into a sentence. Returns null for bugs and outages. */
export function explain(error: unknown): string | null {
  if (error instanceof UserError) return error.message;
  if (!(error instanceof DiscordAPIError)) return null;
  switch (error.code) {
    case RESTJSONErrorCodes.MissingPermissions:
      return 'Discord says I am not allowed to do that. Check my permissions and that my role is high enough.';
    case RESTJSONErrorCodes.MissingAccess:
      return 'I cannot see that channel or server resource.';
    case RESTJSONErrorCodes.UnknownMember:
      return 'That person is not in this server.';
    case RESTJSONErrorCodes.UnknownUser:
      return 'That user does not exist.';
    case RESTJSONErrorCodes.UnknownBan:
      return 'That user is not banned.';
    case RESTJSONErrorCodes.UnknownMessage:
      return 'That message no longer exists.';
    default:
      return null;
  }
}
