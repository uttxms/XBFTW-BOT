import { readFile } from 'node:fs/promises';
import {
  ApplicationCommandOptionType,
  PermissionsBitField,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
} from 'discord.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { AccessControl } from '../../src/core/access.js';
import { Cooldowns } from '../../src/core/cooldowns.js';
import { toCsv } from '../../src/core/csv.js';
import { BOT_PERMISSIONS } from '../../src/core/client.js';
import { isGatewayEvent } from '../../src/core/event.js';
import { loadDefinitions } from '../../src/core/loader.js';
import { CommandRegistry } from '../../src/core/registry.js';
import { renderCommandHelp, renderHelp, usableCommands } from '../../src/features/help/view.js';
import { renderTemplate } from '../../src/features/onboarding/onboarding-service.js';
import { resolveSelection } from '../../src/features/onboarding/role-menus.js';

const access = new AccessControl(new Set(['owner']));
const member = { userId: 'someone', permissions: new PermissionsBitField(['SendMessages']) };
const moderator = { userId: 'mod', permissions: new PermissionsBitField(['ModerateMembers']) };
const owner = { userId: 'owner', permissions: new PermissionsBitField(['Administrator']) };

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

  it('loads every gateway event', async () => {
    const events = await loadDefinitions((file) => file.startsWith('events/'), isGatewayEvent);
    expect(events.length).toBeGreaterThan(50);
    expect(new Set(events.map(({ name }) => name)).size).toBe(events.length);
  });
});

describe('access', () => {
  it('shows people only what they can use', () => {
    const names = (viewer: typeof member) =>
      usableCommands({ access, registry }, viewer).map((command) => command.data.name);
    expect(names(member)).toContain('help');
    expect(names(member)).not.toContain('warn');
    expect(names(moderator)).toContain('warn');
    expect(names(moderator)).not.toContain('ban');
    expect(names(owner)).toContain('owner');
    expect(names({ ...owner, userId: 'other admin' })).not.toContain('owner');
  });

  it('pages through help and never offers a page that does not exist', () => {
    const page = renderHelp({ access, registry }, owner, 'moderation', 99);
    expect(page.embeds[0]?.data.footer?.text).toMatch(/Page (\d+) of \1/);
    expect(renderHelp({ access, registry }, member, 'owner', 0).embeds[0]?.data.title).toBe(
      'Commands you can use',
    );
    expect(() => renderCommandHelp({ access, registry }, member, 'ban')).toThrow(/no such command/);
  });

  it('enforces cooldowns', () => {
    const cooldowns = new Cooldowns();
    expect(cooldowns.take('u:ping', 3, 0)).toBe(0);
    expect(cooldowns.take('u:ping', 3, 1_000)).toBe(2);
    expect(cooldowns.take('u:ping', 3, 3_000)).toBe(0);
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
  const offered = ['a', 'b', 'c'];
  it('toggles with buttons', () => {
    const mode = { toggle: true, exclusive: false };
    expect(resolveSelection(offered, new Set(['a']), ['b'], mode)).toEqual({ add: ['b'], remove: [] });
    expect(resolveSelection(offered, new Set(['a']), ['a'], mode)).toEqual({ add: [], remove: ['a'] });
  });
  it('swaps in a menu that allows one role', () => {
    const mode = { toggle: true, exclusive: true };
    expect(resolveSelection(offered, new Set(['a']), ['b'], mode)).toEqual({ add: ['b'], remove: ['a'] });
  });
  it('sets the whole choice with a dropdown and ignores roles from elsewhere', () => {
    const mode = { toggle: false, exclusive: false };
    expect(resolveSelection(offered, new Set(['a', 'x']), ['b', 'admin'], mode)).toEqual({
      add: ['b'],
      remove: ['a'],
    });
  });
});
