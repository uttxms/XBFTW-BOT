import { expect, it, vi } from 'vitest';
import { ALICE, BOB, BOT, GENERAL, GUILD, MOD, OWNER } from '../support/fake-discord.js';
import { useWorld } from '../support/world.js';

const world = useWorld();

/** Jumps ahead to a moment in a coming year, so that it does not matter when the tests run. */
const YEAR = new Date().getUTCFullYear() + 1;
const goTo = (time: string, year = YEAR) => vi.setSystemTime(new Date(`${year}-${time}:00Z`));
const announce = () => world.ctx.birthdays.announce();
const posts = () =>
  world.discord.requests
    .filter(({ method, path }) => method === 'POST' && path.endsWith(`/${GENERAL}/messages`))
    .map(({ body }) => body as { content: string; allowed_mentions: unknown });

it('congratulates people once, in the chosen channel, at 9:00 in the time zone of the server', async () => {
  goTo('03-01T12:00');
  expect((await world.as(ALICE).run('birthday set', { month: 3, day: 14 })).text).toContain(
    'No channel is chosen yet',
  );
  goTo('03-14T14:00');
  await announce();
  expect(posts()).toHaveLength(0);

  await world.as(MOD).run('settings timezone', { zone: 'America/Toronto' });
  expect((await world.as(MOD).run('settings birthdays', { channel: GENERAL })).text).toContain(
    `<#${GENERAL}> at 9:00, America/Toronto`,
  );
  expect((await world.as(BOB).run('birthday set', { month: 3, day: 14 })).text).toContain(
    `I will post in <#${GENERAL}>`,
  );
  await world.as(MOD).run('birthday set', { month: 3, day: 15 });
  goTo('03-14T12:59');
  await announce();
  expect(posts()).toHaveLength(0);

  goTo('03-14T13:00');
  await announce();
  await announce();
  expect(posts()).toHaveLength(1);
  expect(posts()[0]).toMatchObject({
    content: `🎂 Happy birthday, <@${ALICE}> and <@${BOB}>! 🎉`,
    allowed_mentions: { users: [ALICE, BOB] },
  });

  goTo('03-14T14:00', YEAR + 1);
  await announce();
  expect(posts()).toHaveLength(2);

  await world.as(MOD).run('settings birthdays');
  goTo('03-15T14:00', YEAR + 1);
  await announce();
  expect(posts()).toHaveLength(2);
});

it('tries again when Discord refuses the message', async () => {
  goTo('03-14T12:00');
  await world.as(MOD).run('settings birthdays', { channel: GENERAL });
  await world.as(ALICE).run('birthday set', { month: 3, day: 14 });
  world.discord.refuse('POST', new RegExp(`/${GENERAL}/messages$`), 50013);
  await announce();
  expect(await world.db.birthday.findFirst()).toMatchObject({ announcedOn: null });
  world.discord.allowAll();
  await announce();
  expect(world.discord.messagesIn(GENERAL).map(({ content }) => content)).toEqual([
    `🎂 Happy birthday, <@${ALICE}>! 🎉`,
  ]);
});

it('lets only people with Manage Server change the birthday of someone else', async () => {
  const refused = await world.as(BOB).run('birthday set', { month: 5, day: 2, member: ALICE });
  expect(refused.text).toContain('You need **Manage Server**');
  expect(await world.db.birthday.count()).toBe(0);

  const saved = await world.as(MOD).run('birthday set', { month: 5, day: 2, member: ALICE });
  expect(saved.text).toContain(`<@${ALICE}>: **May 2**`);
  expect((await world.as(BOB).run('birthday remove', { member: ALICE })).text).toContain('Manage Server');
  expect(await world.db.birthday.findMany()).toMatchObject([
    { guildId: GUILD, userId: ALICE, month: 5, day: 2 },
  ]);

  // It stays theirs to correct or delete.
  await world.as(ALICE).run('birthday set', { month: 5, day: 3, member: ALICE });
  expect(await world.db.birthday.findMany()).toMatchObject([{ userId: ALICE, day: 3 }]);
  expect((await world.as(ALICE).run('birthday remove')).text).toContain('Birthday removed');
  expect((await world.as(MOD).run('birthday remove', { member: ALICE })).text).toContain(
    'No birthday is saved for',
  );
});

it('refuses dates that do not exist, bots, and people who are not here', async () => {
  const mod = world.as(MOD);
  expect((await mod.run('birthday set', { month: 2, day: 30 })).text).toContain('February 30 does not exist');
  expect((await mod.run('birthday set', { month: 2, day: 3, member: BOT })).text).toContain('Bots');
  expect((await mod.run('birthday set', { month: 2, day: 3, member: '400000000000000099' })).text).toContain(
    'not in this server',
  );
  expect(await world.db.birthday.count()).toBe(0);
});

it('lists who is next, without people who left', async () => {
  goTo('12-30T12:00');
  const list = async () => (await world.as(BOB).run('birthday list')).text;
  expect(await list()).toContain('Nobody saved one yet');
  await world.as(ALICE).run('birthday set', { month: 1, day: 5 });
  await world.as(MOD).run('birthday set', { month: 12, day: 30 });
  await world.as(OWNER).run('birthday set', { month: 12, day: 31 });
  expect(await list()).toBe(
    `Upcoming birthdays\n**December 30**: <@${MOD}> (today 🎉)\n` +
      `**December 31**: <@${OWNER}> (tomorrow)\n**January 5**: <@${ALICE}>`,
  );

  world.discord.leave(ALICE);
  await world.settle();
  expect(await list()).not.toContain(ALICE);
});

it('forgets a birthday when the data of a member is deleted', async () => {
  await world.as(ALICE).run('birthday set', { month: 1, day: 5 });
  await (await world.as(OWNER).run('data delete-member', { user: ALICE })).press('Delete');
  expect(await world.db.birthday.count()).toBe(0);
});
