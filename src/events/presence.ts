import { ActivityType, type Presence } from 'discord.js';
import { changes, isEmpty } from '../core/diff.js';
import { gatewayEvent } from '../core/event.js';
import type { JsonObject } from '../pipeline/events.js';

const activitiesOf = (presence: Presence | null): JsonObject[] =>
  (presence?.activities ?? []).map((activity) => ({
    type: ActivityType[activity.type] ?? String(activity.type),
    name: activity.name,
    details: activity.details,
    state: activity.state,
  }));

export default gatewayEvent('presenceUpdate', ({ pipeline }, before, after) => {
  if (!after.guild || after.user?.bot) return;
  const base = { guildId: after.guild.id, userId: after.userId, live: after };

  const status = changes<Presence | null>(before, after, {
    status: (presence) => presence?.status ?? 'offline',
    devices: (presence) => Object.keys(presence?.clientStatus ?? {}).sort(),
  });
  if (!isEmpty(status)) pipeline.publish({ ...base, type: 'presence.status', data: status });

  const activities = activitiesOf(after);
  if (JSON.stringify(activitiesOf(before)) !== JSON.stringify(activities)) {
    pipeline.publish({ ...base, type: 'presence.activity', data: { activities } });
  }
});
