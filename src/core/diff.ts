import type { JsonObject, JsonValue } from '../pipeline/events.js';

/** Compares chosen properties and returns only those that changed, as `{ from, to }`. */
export function changes<T>(before: T, after: T, read: Record<string, (value: T) => JsonValue>): JsonObject {
  const result: JsonObject = {};
  for (const [name, get] of Object.entries(read)) {
    const from = get(before);
    const to = get(after);
    if (JSON.stringify(from) !== JSON.stringify(to)) result[name] = { from, to };
  }
  return result;
}

export const isEmpty = (value: object): boolean => Object.keys(value).length === 0;

/** Ids present in only one of two collections. */
export function membership(before: Iterable<string>, after: Iterable<string>) {
  const old = new Set(before);
  const now = new Set(after);
  return {
    added: [...now].filter((id) => !old.has(id)),
    removed: [...old].filter((id) => !now.has(id)),
  };
}
