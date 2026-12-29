import {
  ActionRowBuilder,
  ApplicationCommandOptionType,
  PermissionsBitField,
  StringSelectMenuBuilder,
  type APIApplicationCommandOption,
} from 'discord.js';
import type { AppContext } from '../../app.js';
import { listPermissions } from '../../core/access.js';
import { COMMAND_CATEGORIES, type Command, type CommandCategory } from '../../core/command.js';
import { UserError } from '../../core/errors.js';
import { embed, pageButtons } from '../../core/ui.js';

const PAGE_SIZE = 6;

export interface Viewer {
  userId: string;
  permissions: PermissionsBitField;
}

/** Commands the viewer may use, by the same rules the dispatcher applies. */
export function usableCommands(
  { access, registry }: Pick<AppContext, 'access' | 'registry'>,
  viewer: Viewer,
) {
  return [...registry.commands.values()].filter(
    (command) => access.refusal(command, viewer.userId, viewer.permissions) === null,
  );
}

/** One line per thing that can be typed or clicked. Subcommands count on their own. */
export function usageLines(command: Command): string[] {
  if (command.kind !== 'slash') {
    const target = command.kind === 'user' ? 'a member' : 'a message';
    return [`**${command.data.name}**: right-click ${target}, then Apps`];
  }
  const { name, description, options = [] } = command.data.toJSON();
  const subcommands = options.filter((option) => option.type === ApplicationCommandOptionType.Subcommand);
  if (subcommands.length === 0) return [`\`/${name}${parameters(options)}\`\n${description}`];
  return subcommands.map(
    (sub) => `\`/${name} ${sub.name}${parameters(sub.options ?? [])}\`\n${sub.description}`,
  );
}

const parameters = (options: APIApplicationCommandOption[]): string =>
  options.map(({ name, required }) => (required ? ` <${name}>` : ` [${name}]`)).join('');

export function renderHelp(
  ctx: Pick<AppContext, 'access' | 'registry'>,
  viewer: Viewer,
  requested: CommandCategory | null,
  page: number,
) {
  const commands = usableCommands(ctx, viewer);
  const categories = (Object.keys(COMMAND_CATEGORIES) as CommandCategory[]).filter((category) =>
    commands.some((command) => command.category === category),
  );
  const category = requested && categories.includes(requested) ? requested : null;

  const menu = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('help')
      .setPlaceholder('Choose a category')
      .addOptions(
        categories.map((value) => ({
          value,
          label: COMMAND_CATEGORIES[value],
          default: value === category,
        })),
      ),
  );
  if (!category) {
    const overview = categories.map((value) => {
      const names = commands
        .filter((command) => command.category === value)
        .map((command) =>
          command.kind === 'slash' ? `\`/${command.data.name}\`` : `\`${command.data.name}\``,
        );
      return { name: COMMAND_CATEGORIES[value], value: names.join(' ') };
    });
    return {
      embeds: [
        embed(
          'info',
          'Commands you can use',
          'Choose a category for details, or use `/help command:`.',
        ).addFields(overview),
      ],
      components: [menu],
    };
  }
  const lines = commands.filter((command) => command.category === category).flatMap(usageLines);
  const pages = Math.ceil(lines.length / PAGE_SIZE);
  const current = Math.min(Math.max(page, 0), pages - 1);
  return {
    embeds: [
      embed(
        'info',
        COMMAND_CATEGORIES[category],
        lines.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE).join('\n\n'),
      ).setFooter({ text: `Page ${current + 1} of ${pages}. <required> [optional]` }),
    ],
    components: [...(pages > 1 ? [pageButtons(current, pages, (to) => `help:${category}:${to}`)] : []), menu],
  };
}

export function renderCommandHelp(
  ctx: Pick<AppContext, 'access' | 'registry'>,
  viewer: Viewer,
  name: string,
) {
  const command = usableCommands(ctx, viewer).find((candidate) => candidate.data.name === name);
  if (!command) throw new UserError('There is no such command that you can use.');
  const needs = command.permissions?.length
    ? `\n\nNeeds ${listPermissions(new PermissionsBitField(command.permissions).toArray())}.`
    : '';
  return {
    embeds: [
      embed('info', command.kind === 'slash' ? `/${name}` : name, usageLines(command).join('\n\n') + needs),
    ],
  };
}
