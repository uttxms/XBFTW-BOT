import {
  ActionRowBuilder,
  AuditLogEvent,
  ButtonBuilder,
  ButtonStyle,
  type Client,
  type GuildAuditLogsEntry,
  type GuildMember,
  type Message,
} from 'discord.js';
import type { Database } from '../../core/database.js';
import { UserError } from '../../core/errors.js';
import type { Logger } from '../../core/logger.js';
import { embed } from '../../core/ui.js';
import type { BotEvent } from '../../pipeline/events.js';
import type { EventPipeline, PipelineHandler } from '../../pipeline/pipeline.js';
import type { SettingsService } from '../../services/settings.js';
import { RaidDetector, SpamDetector, suspicionsAbout } from './detectors.js';
import type { MemberAction, ModerationService } from './moderation-service.js';

/** Watches for spam, raids and suspicious joins, and records moderation done outside the bot. */
export class Guardian implements PipelineHandler {
  readonly name = 'guardian';
  readonly role = 'actor';
  private readonly spam = new SpamDetector();
  private readonly raids = new RaidDetector();

  constructor(
    private readonly client: Client,
    private readonly db: Database,
    private readonly settings: SettingsService,
    private readonly moderation: ModerationService,
    private readonly pipeline: EventPipeline,
    private readonly logger: Logger,
  ) {}

  async handle(event: BotEvent): Promise<void> {
    if (event.type === 'message.create' && !event.live.recovered) await this.checkSpam(event.live.message);
    else if (event.type === 'member.join') await this.checkJoin(event.live);
    else if (event.type === 'audit.entry') await this.recordExternal(event.guildId, event.live);
  }

  private async checkSpam(message: Message<true>): Promise<void> {
    const { antiSpam, exemptChannelIds, exemptRoleIds } = this.settings.get(message.guildId).moderation;
    if (!antiSpam.enabled || message.author.bot || message.webhookId) return;
    const member = message.member;
    if (!member || member.permissions.has('ManageMessages')) return;
    if (member.roles.cache.hasAny(...exemptRoleIds)) return;
    if (exemptChannelIds.some((id) => id === message.channelId || id === message.channel.parentId)) return;

    const found = this.spam.inspect(
      {
        id: message.id,
        channelId: message.channelId,
        sender: `${message.guildId}:${message.author.id}`,
        content: message.content,
        mentions:
          message.mentions.users.size + message.mentions.roles.size + (message.mentions.everyone ? 1 : 0),
      },
      antiSpam,
    );
    if (!found) return;

    if (found.first) {
      this.pipeline.publish({
        type: 'moderation.spam',
        guildId: message.guildId,
        userId: message.author.id,
        channelId: message.channelId,
        data: { reason: found.reason, action: antiSpam.action, messages: found.messages.length },
      });
    }
    const removals = found.messages.map(async ({ id, channelId }) => {
      const channel = message.guild.channels.cache.get(channelId) ?? message.channel;
      if (channel.isTextBased()) await channel.messages.delete(id);
    });
    for (const result of await Promise.allSettled(removals)) {
      if (result.status === 'rejected')
        this.logger.debug({ err: result.reason as unknown }, 'Spam message was not deleted');
    }
    if (!found.first || antiSpam.action === 'delete') return;
    try {
      await this.moderation.act({
        guild: message.guild,
        action: antiSpam.action.toUpperCase() as MemberAction,
        target: message.author,
        moderator: null,
        reason: `Anti-spam: ${found.reason}`,
        source: 'AUTOMOD',
        ...(antiSpam.action === 'timeout' && { durationMs: antiSpam.timeoutMinutes * 60_000 }),
      });
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      await this.alert(
        message.guildId,
        'Anti-spam could not act',
        `<@${message.author.id}>: ${error.message}`,
      );
    }
  }

  private async checkJoin(member: GuildMember): Promise<void> {
    const { antiRaid, suspiciousJoins } = this.settings.get(member.guild.id).moderation;
    const guildId = member.guild.id;

    const raiders = antiRaid.enabled ? this.raids.record(guildId, member.id, antiRaid) : null;
    if (raiders) {
      this.pipeline.publish({
        type: 'moderation.raid',
        guildId,
        data: { joins: raiders.length, windowSeconds: antiRaid.windowSeconds, members: raiders },
      });
      const shown = raiders.slice(0, 30).map((id) => `<@${id}>`);
      await this.alert(
        guildId,
        'Possible raid',
        `**${raiders.length} people** joined within ${antiRaid.windowSeconds} seconds.\n\n` +
          `${shown.join(' ')}${raiders.length > shown.length ? ` and ${raiders.length - shown.length} more` : ''}\n\n` +
          'Nobody was removed. An administrator can lock every channel with the button below.',
        [
          new ButtonBuilder()
            .setCustomId('raid-lockdown')
            .setLabel('Lock down the server')
            .setStyle(ButtonStyle.Danger),
        ],
      );
    }

    if (!suspiciousJoins.enabled || member.user.bot) return;
    const reasons = suspicionsAbout(
      {
        accountCreatedAt: member.user.createdTimestamp,
        hasAvatar: member.user.avatar !== null,
        username: `${member.user.username} ${member.user.globalName ?? ''}`,
        previousCases: await this.db.moderationCase.count({
          where: {
            guildId,
            targetId: member.id,
            status: 'APPLIED',
            type: { in: ['WARN', 'TIMEOUT', 'KICK', 'BAN'] },
          },
        }),
      },
      suspiciousJoins.minAccountAgeDays,
    );
    if (reasons.length === 0) return;
    this.pipeline.publish({
      type: 'moderation.suspicious_join',
      guildId,
      userId: member.id,
      data: { reasons },
    });
    await this.alert(
      guildId,
      'Suspicious join',
      `<@${member.id}> (\`${member.user.username}\`)\n${reasons.map((reason) => `• ${reason}`).join('\n')}`,
      (['TIMEOUT', 'KICK', 'BAN'] as const).map((action) =>
        new ButtonBuilder()
          .setCustomId(`moderate-open:${action}:${member.id}`)
          .setLabel(action.charAt(0) + action.slice(1).toLowerCase())
          .setStyle(action === 'BAN' ? ButtonStyle.Danger : ButtonStyle.Secondary),
      ),
    );
  }

  /** Turns bans, kicks and timeouts done by hand or by other bots into cases. */
  private async recordExternal(guildId: string, entry: GuildAuditLogsEntry): Promise<void> {
    if (!entry.targetId || !entry.executorId || entry.executorId === this.client.user?.id) return;
    const timeout = entry.changes.find((change) => change.key === 'communication_disabled_until');
    const type =
      entry.action === AuditLogEvent.MemberBanAdd
        ? 'BAN'
        : entry.action === AuditLogEvent.MemberBanRemove
          ? 'UNBAN'
          : entry.action === AuditLogEvent.MemberKick
            ? 'KICK'
            : entry.action === AuditLogEvent.MemberUpdate && timeout
              ? timeout.new
                ? 'TIMEOUT'
                : 'UNTIMEOUT'
              : null;
    if (!type) return;
    const record = await this.moderation.cases.createFromAuditLog({
      guildId,
      type,
      source: 'EXTERNAL',
      targetId: entry.targetId,
      moderatorId: entry.executorId,
      reason: entry.reason ?? 'No reason given in Discord',
      details: typeof timeout?.new === 'string' ? { until: timeout.new } : {},
      auditEntryId: entry.id,
      createdAt: entry.createdAt,
    });
    if (!record) return;
    if (type === 'BAN' || type === 'UNBAN') {
      await this.moderation.cases.clearBanTimers(guildId, entry.targetId, record.number);
    }
    this.moderation.publishCase(record);
  }

  private async alert(
    guildId: string,
    title: string,
    description: string,
    buttons: ButtonBuilder[] = [],
  ): Promise<void> {
    const { moderation, logging } = this.settings.get(guildId);
    const channelId = moderation.alertChannelId ?? logging.defaultChannelId;
    if (!channelId) return;
    try {
      const channel = await this.client.channels.fetch(channelId);
      if (!channel?.isSendable()) return;
      await channel.send({
        embeds: [embed('danger', title, description).setTimestamp()],
        components: buttons.length > 0 ? [new ActionRowBuilder<ButtonBuilder>().addComponents(buttons)] : [],
      });
    } catch (err) {
      this.logger.warn({ err, guildId, channelId }, 'Could not post a moderation alert');
    }
  }
}
