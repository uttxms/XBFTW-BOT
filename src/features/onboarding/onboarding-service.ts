import type { Client, GuildMember } from 'discord.js';
import { GuildFeature, GuildMemberFlags } from 'discord.js';
import type { Database } from '../../core/database.js';
import { UserError, type ErrorReporter } from '../../core/errors.js';
import type { BotEvent } from '../../pipeline/events.js';
import type { EventPipeline, PipelineHandler } from '../../pipeline/pipeline.js';
import type { SettingsService } from '../../services/settings.js';
import { describeMember } from '../analytics/member-directory.js';
import { assertSelfAssignable } from './role-rules.js';

/** Fills in `{user}`, `{username}`, `{server}` and `{count}`. */
export function renderTemplate(
  template: string,
  values: { user: string; username: string; server: string; count: number },
): string {
  return template.replace(/\{(user|username|server|count)\}/g, (_match, name: keyof typeof values) =>
    String(values[name]),
  );
}

/** Greets members, gives default roles, verifies people, and tracks who finished onboarding. */
export class OnboardingService implements PipelineHandler {
  readonly name = 'onboarding';
  readonly role = 'actor';

  constructor(
    private readonly client: Client,
    private readonly db: Database,
    private readonly settings: SettingsService,
    private readonly pipeline: EventPipeline,
    private readonly errors: ErrorReporter,
  ) {}

  async handle(event: BotEvent): Promise<void> {
    if (event.type === 'member.join') {
      const member = event.live;
      if (member.user.bot) return;
      const { welcomeChannelId, welcomeMessage } = this.settings.get(event.guildId).onboarding;
      await Promise.all([
        this.greet(event.guildId, welcomeChannelId, welcomeMessage, member.id, member.user.username),
        // A role would let someone past Discord's rules screening, so wait until they accepted the rules.
        member.pending ? undefined : this.giveDefaultRoles(member),
      ]);
    } else if (event.type === 'member.leave' && event.userId) {
      const { goodbyeChannelId, goodbyeMessage } = this.settings.get(event.guildId).onboarding;
      const username = typeof event.data.username === 'string' ? event.data.username : 'A member';
      await this.greet(event.guildId, goodbyeChannelId, goodbyeMessage, event.userId, username);
    } else if (event.type === 'member.flags') {
      if ('passedScreening' in event.data && !event.live.pending) await this.giveDefaultRoles(event.live);
      await this.checkCompletion(event.live);
    }
  }

  async verify(member: GuildMember, answer?: string): Promise<void> {
    const { verification } = this.settings.get(member.guild.id).onboarding;
    if (!verification.enabled || !verification.roleId) throw new UserError('Verification is turned off.');
    if (verification.question && normalize(answer ?? '') !== normalize(verification.answer)) {
      throw new UserError('That is not the right answer. Check the server rules and try again.');
    }
    const role = member.guild.roles.cache.get(verification.roleId);
    if (!role) throw new UserError('The verification role no longer exists. Please tell an admin.');
    assertSelfAssignable(member.guild, role);
    await member.roles.add(role, 'Verified');
    await this.completeStep(member, 'verifiedAt', 'verification');
  }

  async rolesSelected(member: GuildMember): Promise<void> {
    await this.completeStep(member, 'rolesSelectedAt', 'role selection');
  }

  /** The steps a server asks of new members. Empty when it uses no onboarding at all. */
  requiredSteps(member: GuildMember, row: { verifiedAt: Date | null; rolesSelectedAt: Date | null }) {
    const { verification, requireRoleSelection } = this.settings.get(member.guild.id).onboarding;
    const { features } = member.guild;
    return [
      ...(features.includes(GuildFeature.MemberVerificationGateEnabled)
        ? [{ name: 'Accept the rules', done: !member.pending }]
        : []),
      ...(member.flags.has(GuildMemberFlags.StartedOnboarding)
        ? [{ name: 'Discord onboarding', done: member.flags.has(GuildMemberFlags.CompletedOnboarding) }]
        : []),
      ...(verification.enabled ? [{ name: 'Verification', done: row.verifiedAt !== null }] : []),
      ...(requireRoleSelection ? [{ name: 'Choose roles', done: row.rolesSelectedAt !== null }] : []),
    ];
  }

  private async completeStep(
    member: GuildMember,
    field: 'verifiedAt' | 'rolesSelectedAt',
    step: string,
  ): Promise<void> {
    await this.ensureRow(member);
    const { count } = await this.db.member.updateMany({
      where: { guildId: member.guild.id, userId: member.id, [field]: null },
      data: { [field]: new Date() },
    });
    if (count > 0) {
      this.pipeline.publish({
        type: 'onboarding.step',
        guildId: member.guild.id,
        userId: member.id,
        data: { step },
      });
    }
    await this.checkCompletion(member);
  }

  private async checkCompletion(member: GuildMember): Promise<void> {
    if (member.user.bot) return;
    const row = await this.ensureRow(member);
    const steps = this.requiredSteps(member, row);
    if (row.onboardingCompletedAt || steps.length === 0 || steps.some((step) => !step.done)) return;
    const { count } = await this.db.member.updateMany({
      where: { guildId: member.guild.id, userId: member.id, onboardingCompletedAt: null },
      data: { onboardingCompletedAt: new Date() },
    });
    if (count === 0) return;
    this.pipeline.publish({
      type: 'onboarding.complete',
      guildId: member.guild.id,
      userId: member.id,
      data: {
        minutesAfterJoining: member.joinedTimestamp
          ? Math.round((Date.now() - member.joinedTimestamp) / 60_000)
          : null,
      },
    });
  }

  private async ensureRow(member: GuildMember) {
    const row = describeMember(member);
    return this.db.member.upsert({
      where: { guildId_userId: { guildId: row.guildId, userId: row.userId } },
      create: { ...row, joinCount: 1 },
      update: {},
    });
  }

  private async giveDefaultRoles(member: GuildMember): Promise<void> {
    const roles = this.settings
      .get(member.guild.id)
      .onboarding.defaultRoleIds.filter((id) => member.guild.roles.cache.get(id)?.editable);
    // One request per role, because a list would overwrite roles that someone else gives at the same time.
    for (const id of roles) await member.roles.add(id, 'Default roles');
  }

  private async greet(
    guildId: string,
    channelId: string | null,
    template: string,
    userId: string,
    username: string,
  ): Promise<void> {
    if (!channelId || !template) return;
    const guild = this.client.guilds.cache.get(guildId);
    try {
      const channel = await this.client.channels.fetch(channelId);
      if (!guild || !channel?.isSendable()) return;
      await channel.send({
        content: renderTemplate(template, {
          user: `<@${userId}>`,
          username,
          server: guild.name,
          count: guild.memberCount,
        }).slice(0, 2000),
        allowedMentions: { users: [userId] },
      });
    } catch (error) {
      this.errors.report('onboarding:greeting', error, guildId);
    }
  }
}

const normalize = (text: string): string => text.trim().toLowerCase().replace(/\s+/g, ' ');
