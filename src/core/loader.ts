import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SOURCE_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/**
 * Imports every module in the folders that match, and returns their default exports in a stable order.
 * A file may export one definition or an array of related ones.
 */
export async function loadDefinitions<T>(
  matches: (relativePath: string) => boolean,
  isDefinition: (value: unknown) => value is T,
): Promise<T[]> {
  const entries = await readdir(SOURCE_ROOT, { recursive: true });
  const files = entries
    .map((entry) => entry.split(path.sep).join('/'))
    .filter((entry) => /(?<!\.d)\.[jt]s$/.test(entry) && matches(entry))
    .sort();

  const definitions: T[] = [];
  for (const file of files) {
    const module = (await import(pathToFileURL(path.join(SOURCE_ROOT, file)).href)) as { default?: unknown };
    const exported = Array.isArray(module.default) ? (module.default as unknown[]) : [module.default];
    for (const value of exported) {
      if (!isDefinition(value)) throw new Error(`${file} does not export a valid definition by default`);
      definitions.push(value);
    }
  }
  return definitions;
}
