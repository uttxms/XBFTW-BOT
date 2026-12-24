import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  LabelBuilder,
  ModalBuilder,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { slashCommand, subcommands } from '../../../core/command.js';
import { UserError } from '../../../core/errors.js';
import { embed, respond, success } from '../../../core/ui.js';
import { toggled } from '../../moderation/commands/automod.js';
import { assertSelfAssignable } from '../role-rules.js';

export default slashCommand({
  category: 'onboarding',
  permissions: ['ManageGuild'],
  data: new SlashCommandBuilder()
    .setName('onboarding')
    .setDescription('Set up how new members are welcomed')
    .addSubcommand((sub) =>
      sub
        .setName('channels')
        .setDescription('Choose where welcome and goodbye messages go. Leave one out to turn it off')
        .addChannelOption((option) =>
          option
            .setName('welcome')
            .setDescription('For welcome messages')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
        )
        .addChannelOption((option) =>
          option
            .setName('goodbye')
            .setDescription('For goodbye messages')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
        ),
    )
    .addSubcommand((sub) => sub.setName('messages').setDescription('Write the welcome and goodbye messages'))
    .addSubcommand((sub) =>
      sub
        .setName('default-role')
        .setDescription('Give every new member a role. Use it again on a role to stop')
        .addRoleOption((option) => option.setName('role').setDescription('The role').setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('verification')
        .setDescription('Let new members press a button to get a role')
        .addBooleanOption((option) =>
          option.setName('enabled').setDescription('Turn it on or off').setRequired(true),
        )
        .addRoleOption((option) => option.setName('role').setDescription('Role that verified members get'))
        .addStringOption((option) =>
          option.setName('question').setDescription('Question to answer first').setMaxLength(45),
        )
        .addStringOption((option) =>
          option.setName('answer').setDescription('The right answer. Case does not matter').setMaxLength(100),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('verification-panel')
        .setDescription('Post the verification button')
        .addChannelOption((option) =>
          option
            .setName('channel')
            .setDescription('Where')
            .setRequired(true)
            .addChannelTypes(ChannelType.GuildText),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('require-roles')
        .setDescription('Count onboarding as complete only after someone used a role menu')
        .addBooleanOption((option) =>
          option.setName('required').setDescription('Required?').setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('status')
        .setDescription('Show completion for the server or one member')
        .addUserOption((option) => option.setName('member').setDescription('Only this member')),
    ),
  execute: subcommands({
    async channels({ settings }, interaction) {
      const welcome = interaction.options.getChannel('welcome');
      const goodbye = interaction.options.getChannel('goodbye');
      await settings.update(
        interaction.guildId,
        interaction.user.id,
        `Welcome in ${welcome ? `<#${welcome.id}>` : 'no channel'}, goodbye in ${goodbye ? `<#${goodbye.id}>` : 'no channel'}`,
        ({ onboarding }) => {
          onboarding.welcomeChannelId = welcome?.id ?? null;
          onboarding.goodbyeChannelId = goodbye?.id ?? null;
        },
      );
      await respond(
        interaction,
        success(
          'Channels updated',
          `Welcome: ${welcome ? `<#${welcome.id}>` : 'off'}\nGoodbye: ${goodbye ? `<#${goodbye.id}>` : 'off'}`,
        ),
      );
    },
    async messages({ settings }, interaction) {
      const { welcomeMessage, goodbyeMessage } = settings.get(interaction.guildId).onboarding;
      const field = (id: string, value: string) =>
        new TextInputBuilder()
          .setCustomId(id)
          .setStyle(TextInputStyle.Paragraph)
          .setMaxLength(1500)
          .setRequired(true)
          .setValue(value);
      const hint = 'You can use {user}, {username}, {server} and {count}';
      await interaction.showModal(
        new ModalBuilder()
          .setCustomId('greetings')
          .setTitle('Welcome and goodbye')
          .addLabelComponents(
            new LabelBuilder()
              .setLabel('Welcome message')
              .setDescription(hint)
              .setTextInputComponent(field('welcome', welcomeMessage)),
            new LabelBuilder()
              .setLabel('Goodbye message')
              .setDescription(hint)
              .setTextInputComponent(field('goodbye', goodbyeMessage)),
          ),
      );
    },
    async 'default-role'({ settings }, interaction) {
      const role = interaction.options.getRole('role', true);
      const active = settings.get(interaction.guildId).onboarding.defaultRoleIds.includes(role.id);
      if (!active) assertSelfAssignable(interaction.guild, role, interaction.member);
      const { onboarding } = await settings.update(
        interaction.guildId,
        interaction.user.id,
        `Default role ${active ? 'removed' : 'added'}: <@&${role.id}>`,
        (draft) => {
          draft.onboarding.defaultRoleIds = toggled(draft.onboarding.defaultRoleIds, role.id);
        },
      );
      await respond(
        interaction,
        success(
          'Default roles updated',
          onboarding.defaultRoleIds.map((id) => `<@&${id}>`).join(' ') || 'There are none now.',
        ),
      );
    },
    async verification({ settings }, interaction) {
      const { options, guild } = interaction;
      const enabled = options.getBoolean('enabled', true);
      const role = options.getRole('role');
      const question = options.getString('question');
      const answer = options.getString('answer');
      if (role) assertSelfAssignable(guild, role, interaction.member);
      if (Boolean(question) !== Boolean(answer)) throw new UserError('Give both a question and its answer.');
      if (enabled && !role && !settings.get(guild.id).onboarding.verification.roleId) {
        throw new UserError('Choose the role that verified members get.');
      }
      const { onboarding } = await settings.update(
        guild.id,
        interaction.user.id,
        `Verification turned ${enabled ? 'on' : 'off'}`,
        ({ onboarding: { verification } }) => {
          verification.enabled = enabled;
          if (role) {
            // Naming a role sets verification up anew, so an old question does not linger.
            verification.roleId = role.id;
            verification.question = question ?? '';
            verification.answer = answer ?? '';
          } else if (question && answer) {
            verification.question = question;
            verification.answer = answer;
          }
        },
      );
      const { verification } = onboarding;
      await respond(
        interaction,
        success(
          `Verification is ${enabled ? 'on' : 'off'}`,
          enabled
            ? `Role: <@&${verification.roleId}>\nQuestion: ${verification.question || 'none'}\nPost the button with /onboarding verification-panel.`
            : undefined,
        ),
      );
    },
    async 'verification-panel'({ settings }, interaction) {
      const { onboarding } = settings.get(interaction.guildId);
      if (!onboarding.verification.enabled) throw new UserError('Turn verification on first.');
      const channel = interaction.guild.channels.cache.get(
        interaction.options.getChannel('channel', true).id,
      );
      if (!channel?.isSendable()) throw new UserError('I cannot write in that channel.');
      await channel.send({
        embeds: [
          embed(
            'info',
            `Welcome to ${interaction.guild.name}`,
            'Read the rules, then press the button to get access.',
          ),
        ],
        components: [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId('verify').setLabel('Verify').setStyle(ButtonStyle.Success),
          ),
        ],
      });
      await respond(interaction, success('Verification button posted', `<#${channel.id}>`));
    },
    async 'require-roles'({ settings }, interaction) {
      const required = interaction.options.getBoolean('required', true);
      await settings.update(
        interaction.guildId,
        interaction.user.id,
        `Role selection ${required ? 'required' : 'not required'} for onboarding`,
        ({ onboarding }) => {
          onboarding.requireRoleSelection = required;
        },
      );
      await respond(
        interaction,
        success(`Choosing roles is ${required ? 'now' : 'no longer'} part of onboarding`),
      );
    },
    async status({ db, onboarding }, interaction) {
      const user = interaction.options.getUser('member');
      const { guildId } = interaction;
      if (user) {
        const member = await interaction.guild.members.fetch(user.id);
        const row = await db.member.findUnique({ where: { guildId_userId: { guildId, userId: user.id } } });
        const steps = onboarding.requiredSteps(member, {
          verifiedAt: row?.verifiedAt ?? null,
          rolesSelectedAt: row?.rolesSelectedAt ?? null,
        });
        await respond(
          interaction,
          embed(
            'info',
            `Onboarding of ${user.username}`,
            [
              steps.map(({ name, done }) => `${done ? '✅' : '⬜'} ${name}`).join('\n') ||
                'No steps are set up.',
              row?.onboardingCompletedAt
                ? `Completed <t:${Math.floor(row.onboardingCompletedAt.getTime() / 1000)}:R>`
                : 'Not completed as far as I have seen.',
            ].join('\n\n'),
          ),
        );
        return;
      }
      const present = { guildId, leftAt: null, isBot: false };
      const [total, verified, chose, completed] = await Promise.all([
        db.member.count({ where: present }),
        db.member.count({ where: { ...present, verifiedAt: { not: null } } }),
        db.member.count({ where: { ...present, rolesSelectedAt: { not: null } } }),
        db.member.count({ where: { ...present, onboardingCompletedAt: { not: null } } }),
      ]);
      await respond(
        interaction,
        embed(
          'info',
          'Onboarding',
          `**${completed}** of ${total} members completed it.\n${verified} verified, ${chose} chose roles.\n\n` +
            '-# Steps completed before the bot was set up are not known.',
        ),
      );
    },
  }),
});
