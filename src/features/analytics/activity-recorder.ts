import { ActivityType, type Guild, type Presence, type VoiceState } from 'discord.js';
import { cleanText } from '../../core/database.js';
import type { WriteBuffer } from '../../core/write-buffer.js';
import { dayKey } from '../../core/time.js';
import type { BotEvent } from '../../pipeline/events.js';
import type { PipelineHandler } from '../../pipeline/pipeline.js';
import type { PrivacyPolicy } from '../../services/privacy-policy.js';
import type { SettingsService } from '../../services/settings.js';
import type { ActivityWrite } from './activity-buffer.js';
import type { PresenceSnapshot, SessionTracker, VoiceSnapshot } from './session-tracker.js';

/** Counts reactions and commands, and feeds voice and presence states to the session tracker. */
export class ActivityRecorder implements PipelineHandler {
  readonly name = 'activity-recorder';
  readonly role = 'recorder';

  constructor(
    private readonly buffer: WriteBuffer<ActivityWrite>,
    private readonly sessions: SessionTracker,
    private readonly settings: SettingsService,
    private readonly policy: PrivacyPolicy,
  ) {}

  handle(event: BotEvent): void {
    const { guildId, userId } = event;
    if (!userId) return;
    switch (event.type) {
      case 'reaction.add': {
        const day = this.day(event);
        const { user, messageAuthor } = event.live;
        if (!user?.bot) this.buffer.add({ kind: 'user', guildId, userId, day, reactionsGiven: 1 });
        if (
          messageAuthor &&
          !messageAuthor.bot &&
          messageAuthor.id !== userId &&
          this.policy.mayRecordMember(guildId, messageAuthor.id, 'reactions')
        ) {
          this.buffer.add({ kind: 'user', guildId, userId: messageAuthor.id, day, reactionsReceived: 1 });
        }
        break;
      }
      case 'command.use':
        this.buffer.add({ kind: 'user', guildId, userId, day: this.day(event), commands: 1 });
        break;
      case 'voice.join':
      case 'voice.leave':
      case 'voice.move':
      case 'voice.state':
        if (!event.live.member?.user.bot) {
          this.sessions.syncVoice(guildId, userId, voiceSnapshot(event.live));
        }
        break;
      case 'presence.status':
      case 'presence.activity':
        this.sessions.syncPresence(guildId, userId, presenceSnapshot(event.live));
        break;
      default:
    }
  }

  /** Opens sessions for what is already going on. Their real start is unknown, and marked so. */
  observeCurrentState(guild: Guild): void {
    for (const state of guild.voiceStates.cache.values()) {
      if (
        state.channelId &&
        !state.member?.user.bot &&
        this.policy.mayRecordMember(guild.id, state.id, 'voice')
      ) {
        this.sessions.syncVoice(guild.id, state.id, voiceSnapshot(state), false);
      }
    }
    for (const presence of guild.presences.cache.values()) {
      if (!presence.user?.bot && this.policy.mayRecordMember(guild.id, presence.userId, 'presence')) {
        this.sessions.syncPresence(guild.id, presence.userId, presenceSnapshot(presence), false);
      }
    }
  }

  private day(event: BotEvent): string {
    return dayKey(event.occurredAt.getTime(), this.settings.get(event.guildId).timezone);
  }
}

export function voiceSnapshot(state: VoiceState): VoiceSnapshot | null {
  if (!state.channelId) return null;
  return {
    channelId: state.channelId,
    streaming: state.streaming ?? false,
    camera: state.selfVideo ?? false,
    muted: state.mute ?? false,
    deafened: state.deaf ?? false,
  };
}

export function presenceSnapshot(presence: Presence): PresenceSnapshot {
  const online = presence.status !== 'offline' && presence.status !== 'invisible';
  return {
    status: online ? presence.status : null,
    games: presence.activities
      .filter((activity) => activity.type === ActivityType.Playing)
      .map((activity) => cleanText(activity.name)),
  };
}
