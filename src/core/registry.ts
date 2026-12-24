import {
  InteractionContextType,
  PermissionsBitField,
  type RESTPostAPIApplicationCommandsJSONBody,
} from 'discord.js';
import type { Command, InteractionHandler } from './command.js';
import { loadDefinitions } from './loader.js';

const hasKind = (value: unknown, ...kinds: string[]): boolean =>
  value instanceof Object && 'kind' in value && kinds.includes(String(value.kind)) && 'execute' in value;

/** Every command, button, menu and modal, found by scanning the feature folders. */
export class CommandRegistry {
  private constructor(
    readonly commands: ReadonlyMap<string, Command>,
    private readonly handlers: ReadonlyMap<string, InteractionHandler>,
  ) {}

  static async load(): Promise<CommandRegistry> {
    const commands = await loadDefinitions(
      (file) => /^features\/[^/]+\/commands\//.test(file),
      (value): value is Command => hasKind(value, 'slash', 'user', 'message'),
    );
    const handlers = await loadDefinitions(
      (file) => /^features\/[^/]+\/components\//.test(file),
      (value): value is InteractionHandler => hasKind(value, 'component', 'modal'),
    );
    return new CommandRegistry(
      index(commands, (command) => command.data.name),
      index(handlers, (handler) => `${handler.kind}:${handler.id}`),
    );
  }

  command(name: string): Command | undefined {
    return this.commands.get(name);
  }

  handler(kind: InteractionHandler['kind'], id: string): InteractionHandler | undefined {
    return this.handlers.get(`${kind}:${id}`);
  }

  /** The registration payload. Default permissions come from each command's own access rules. */
  toJSON(): RESTPostAPIApplicationCommandsJSONBody[] {
    return [...this.commands.values()].map((command) => {
      const required = command.ownerOnly
        ? '0'
        : command.permissions?.length
          ? PermissionsBitField.resolve(command.permissions).toString()
          : null;
      return {
        ...command.data.toJSON(),
        contexts: [InteractionContextType.Guild],
        default_member_permissions: required,
      };
    });
  }
}

function index<T>(items: T[], keyOf: (item: T) => string): Map<string, T> {
  const result = new Map<string, T>();
  for (const item of items) {
    const key = keyOf(item);
    if (result.has(key)) throw new Error(`"${key}" is defined twice`);
    result.set(key, item);
  }
  return result;
}
