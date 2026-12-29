import { describe, expect, it } from 'vitest';
import {
  ALICE,
  BLUE_ROLE,
  BOB,
  GENERAL,
  LOGS,
  MOD_ROLE,
  OWNER,
  RED_ROLE,
  snowflake,
} from '../support/fake-discord.js';
import { until, useWorld, type Reply } from '../support/world.js';

const world = useWorld();
const DAY = 86_400_000;
const rolesOf = (id: string) => world.discord.members.get(id)!.roles;
const said = (channel: string) => world.discord.messagesIn(channel).map(({ content }) => content);
const newcomer = () => snowflake(Date.now() - 400 * DAY);

describe('greetings', () => {
  it('welcomes with the message an admin wrote, and says goodbye', async () => {
    const owner = world.as(OWNER);
    await owner.run('onboarding channels', { welcome: GENERAL, goodbye: LOGS });
    const form = await owner.run('onboarding messages');
    const preview = await form.fill({
      welcome: 'Hi {user}, you are number {count} in {server}',
      goodbye: '{username} left',
    });
    expect(preview.text).toContain(`Hi <@${OWNER}>`);

    const id = newcomer();
    world.discord.join(id);
    await until(() => said(GENERAL).length > 0);
    expect(said(GENERAL)).toEqual([`Hi <@${id}>, you are number 6 in Home`]);
    world.discord.leave(id);
    await until(() => said(LOGS).length > 0);
    expect(said(LOGS)[0]).toMatch(/^user\d+ left$/);
  });

  it('pings nobody but the newcomer, even if the message names everyone', async () => {
    const owner = world.as(OWNER);
    await owner.run('onboarding channels', { welcome: GENERAL });
    await (await owner.run('onboarding messages')).fill({ welcome: '@everyone {user}', goodbye: 'Bye' });
    const id = newcomer();
    world.discord.join(id);
    await until(() => said(GENERAL).length > 0);
    expect(world.discord.messagesIn(GENERAL)[0]!.allowed_mentions).toEqual({ users: [id] });
  });
});

describe('default roles', () => {
  it('gives them on joining, or once the rules are accepted', async () => {
    await world.as(OWNER).run('onboarding default-role', { role: RED_ROLE });
    const [open, screened] = [newcomer(), newcomer()];
    world.discord.join(open);
    world.discord.join(screened, { pending: true });
    await until(() => rolesOf(open).length > 0);
    await world.settle();
    expect(rolesOf(open)).toEqual([RED_ROLE]);
    expect(rolesOf(screened)).toEqual([]);
    world.discord.updateMember(screened, { pending: false });
    await until(() => rolesOf(screened).length > 0);
    expect(rolesOf(screened)).toEqual([RED_ROLE]);
  });

  it('refuses a role with power', async () => {
    const reply = await world.as(OWNER).run('onboarding default-role', { role: MOD_ROLE });
    expect(reply.text).toMatch(/grants .*Ban Members[^]*Members must not be able to pick it/);
  });
});

describe('verification', () => {
  const panel = async (options: Record<string, string>) => {
    const owner = world.as(OWNER);
    await owner.run('onboarding verification', { enabled: true, role: BLUE_ROLE, ...options });
    await owner.run('onboarding verification-panel', { channel: GENERAL });
    return world.discord.messagesIn(GENERAL)[0]!;
  };

  it('gives the role for the right answer only', async () => {
    const post = await panel({ question: 'Which rule is first?', answer: 'Be kind' });
    const form = await world.as(ALICE).use(post, 'Verify');
    expect((await form.fill({ answer: 'No idea' })).text).toContain('That is not the right answer');
    expect(rolesOf(ALICE)).toEqual([]);
    expect((await form.fill({ answer: '  be   KIND ' })).text).toContain('You are verified');
    expect(rolesOf(ALICE)).toEqual([BLUE_ROLE]);
  });

  it('counts someone as finished only after every step', async () => {
    const owner = world.as(OWNER);
    const post = await panel({});
    await owner.run('onboarding require-roles', { required: true });
    await world.as(ALICE).use(post, 'Verify');
    expect((await owner.run('onboarding status', { member: ALICE })).text).toMatch(
      /✅ Verification\n⬜ Choose roles[^]*Not completed/,
    );

    await owner.run('rolemenu create', { title: 'Colors', style: 'buttons' });
    await owner.run('rolemenu add', { menu: 1, role: RED_ROLE });
    await owner.run('rolemenu post', { menu: 1, channel: LOGS });
    await world.as(ALICE).use(world.discord.messagesIn(LOGS)[0]!, 'Red');
    await world.settle();
    expect((await owner.run('onboarding status', { member: ALICE })).text).toMatch(
      /✅ Verification\n✅ Choose roles[^]*Completed/,
    );
    expect(await world.db.eventLog.count({ where: { type: 'onboarding.complete', userId: ALICE } })).toBe(1);
  });

  it('needs a role, and a question together with its answer', async () => {
    const owner = world.as(OWNER);
    expect((await owner.run('onboarding verification', { enabled: true })).text).toContain('Choose the role');
    expect(
      (await owner.run('onboarding verification', { enabled: true, role: BLUE_ROLE, question: 'Why?' })).text,
    ).toContain('both a question and its answer');
    expect((await owner.run('onboarding verification-panel', { channel: GENERAL })).text).toContain(
      'Turn verification on first',
    );
  });
});

describe('role menus', () => {
  const colors = async (style: 'buttons' | 'select', onlyOne: boolean) => {
    const owner = world.as(OWNER);
    await owner.run('rolemenu create', { title: 'Colors', style, 'only-one': onlyOne });
    await owner.run('rolemenu add', { menu: 1, role: RED_ROLE, emoji: '🔴' });
    await owner.run('rolemenu add', { menu: 1, role: BLUE_ROLE, label: 'Sea' });
    await owner.run('rolemenu post', { menu: 1, channel: GENERAL });
    return world.discord.messagesIn(GENERAL)[0]!;
  };
  // The bot sees a role change when Discord reports it, a moment after the press.
  const settled = async (reply: Promise<Reply>) => {
    const result = await reply;
    await world.settle();
    return result;
  };

  it('toggles roles with buttons', async () => {
    const post = await colors('buttons', false);
    const alice = world.as(ALICE);
    await settled(alice.use(post, 'Red'));
    await settled(alice.use(post, 'Sea'));
    expect(rolesOf(ALICE).sort()).toEqual([RED_ROLE, BLUE_ROLE]);
    expect((await settled(alice.use(post, 'Red'))).text).toContain(`Removed: <@&${RED_ROLE}>`);
    expect(rolesOf(ALICE)).toEqual([BLUE_ROLE]);
    expect(rolesOf(BOB)).toEqual([]);
  });

  it('swaps the role when only one is allowed', async () => {
    const post = await colors('buttons', true);
    await settled(world.as(ALICE).use(post, 'Red'));
    await settled(world.as(ALICE).use(post, 'Sea'));
    expect(rolesOf(ALICE)).toEqual([BLUE_ROLE]);
  });

  it('sets the whole choice with a dropdown', async () => {
    const post = await colors('select', false);
    await settled(world.as(ALICE).use(post, 'Colors', [RED_ROLE, BLUE_ROLE]));
    expect(rolesOf(ALICE).sort()).toEqual([RED_ROLE, BLUE_ROLE]);
    await settled(world.as(ALICE).use(post, 'Colors', [BLUE_ROLE]));
    expect(rolesOf(ALICE)).toEqual([BLUE_ROLE]);
  });

  it('stops giving out a role that became powerful after the menu was posted', async () => {
    const post = await colors('buttons', false);
    const armed = { ...world.discord.roles.get(RED_ROLE)!, permissions: '8' };
    world.discord.roles.set(RED_ROLE, armed);
    world.discord.emit('GUILD_ROLE_UPDATE', { guild_id: '100000000000000001', role: armed });
    await world.settle();
    expect((await world.as(ALICE).use(post, 'Red')).text).toContain('grants **Administrator**');
    expect(rolesOf(ALICE)).toEqual([]);
  });

  it('updates its post in place, and cleans up when deleted', async () => {
    const owner = world.as(OWNER);
    const post = await colors('buttons', false);
    await owner.run('rolemenu remove', { menu: 1, role: RED_ROLE });
    await owner.run('rolemenu post', { menu: 1 });
    const posts = world.discord.messagesIn(GENERAL);
    expect(posts.map(({ id }) => id)).toEqual([post.id]);
    await expect(world.as(ALICE).use(posts[0]!, 'Red')).rejects.toThrow('The message offers: Sea');
    expect((await owner.run('rolemenu list')).text).toContain(`posted in <#${GENERAL}>`);
    expect(await owner.suggestions('rolemenu post', 'menu', 'col')).toEqual(['#1 Colors']);
    await owner.run('rolemenu delete', { menu: 1 });
    expect(world.discord.messagesIn(GENERAL)).toEqual([]);
    expect((await owner.run('rolemenu list')).text).toContain('There are none yet');
  });

  it('refuses an empty menu and text in place of an emoji', async () => {
    const owner = world.as(OWNER);
    await owner.run('rolemenu create', { title: 'Empty', style: 'select' });
    expect((await owner.run('rolemenu post', { menu: 1, channel: GENERAL })).text).toContain(
      'Add at least one role',
    );
    expect((await owner.run('rolemenu add', { menu: 1, role: RED_ROLE, emoji: 'red' })).text).toContain(
      'Use a single emoji',
    );
  });
});

it('shows progress for the whole server', async () => {
  const { text } = await world.as(OWNER).run('onboarding status');
  expect(text).toContain('Onboarding');
});
