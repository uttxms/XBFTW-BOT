import { readFile } from 'node:fs/promises';
import {
  ApplicationCommandOptionType,
  PermissionsBitField,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
} from 'discord.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { toCsv } from '../../src/core/csv.js';
import { BOT_PERMISSIONS } from '../../src/core/client.js';
import { CommandRegistry } from '../../src/core/registry.js';
import { renderTemplate } from '../../src/features/onboarding/onboarding-service.js';
import { resolveSelection } from '../../src/features/onboarding/role-menus.js';

let registry: CommandRegistry;
beforeAll(async () => {
  registry = await CommandRegistry.load();
});

describe('registration', () => {
  it('finds every command and builds a payload within Discord limits', () => {
    const commands = registry.toJSON();
    expect(commands.length).toBeGreaterThan(30);
    expect(commands.filter((command) => (command.type ?? 1) === 1).length).toBeLessThanOrEqual(100);
    for (const command of commands as RESTPostAPIChatInputApplicationCommandsJSONBody[]) {
      const text = JSON.stringify([command.name, command.description, command.options]);
      expect(text.length, command.name).toBeLessThan(8_000);
    }
  });

  it('gives restricted commands matching default permissions', () => {
    const byName = new Map(registry.toJSON().map((command) => [command.name, command]));
    expect(byName.get('ban')?.default_member_permissions).toBe(String(PermissionsBitField.Flags.BanMembers));
    expect(byName.get('owner')?.default_member_permissions).toBe('0');
    expect(byName.get('help')?.default_member_permissions).toBeNull();
  });

  it('has a handler for every subcommand', async () => {
    for (const command of registry.commands.values()) {
      if (command.kind !== 'slash') continue;
      const json = command.data.toJSON();
      for (const option of json.options ?? []) {
        if (option.type !== ApplicationCommandOptionType.Subcommand) continue;
        const interaction = { options: { getSubcommandGroup: () => null, getSubcommand: () => option.name } };
        // Without a context every handler fails, but a missing one says so.
        await expect(command.execute(undefined as never, interaction as never)).rejects.not.toThrow(
          /has no handler/,
        );
      }
    }
  });

  it('asks for the same permissions in the README as in the code', async () => {
    const readme = await readFile('README.md', 'utf8');
    expect(readme).toContain(`permissions=${PermissionsBitField.resolve(BOT_PERMISSIONS)}&`);
  });
});

describe('text output', () => {
  it('neutralizes formulas in CSV', () => {
    const csv = toCsv([{ a: '=HYPERLINK("x")', b: 'one, two', c: null, d: -5 }], ['a', 'b', 'c', 'd']);
    expect(csv).toBe('a,b,c,d\r\n"\'=HYPERLINK(""x"")","one, two",,-5\r\n');
  });

  it('fills in templates once, so a name cannot add placeholders', () => {
    const values = { user: '<@1>', username: '{server}', server: 'Home', count: 5 };
    expect(renderTemplate('{username} {count} {other}', values)).toBe('{server} 5 {other}');
  });
});

describe('role menus', () => {
  it('ignore a role that the menu does not offer, and leave roles from elsewhere alone', () => {
    const mode = { toggle: false, exclusive: false };
    expect(resolveSelection(['a', 'b', 'c'], new Set(['a', 'x']), ['b', 'admin'], mode)).toEqual({
      add: ['b'],
      remove: ['a'],
    });
  });
});
