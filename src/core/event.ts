import type { ClientEvents } from 'discord.js';
import type { AppContext } from '../app.js';

export interface GatewayEvent<K extends keyof ClientEvents = keyof ClientEvents> {
  name: K;
  execute(ctx: AppContext, ...args: ClientEvents[K]): Promise<void> | void;
}

/** Declares a Discord event listener. Every file in src/events exports one or more of these. */
export function gatewayEvent<K extends keyof ClientEvents>(
  name: K,
  execute: GatewayEvent<K>['execute'],
): GatewayEvent {
  return { name, execute };
}

export function isGatewayEvent(value: unknown): value is GatewayEvent {
  return value instanceof Object && 'name' in value && 'execute' in value;
}
