import { createDatabase, type Database } from '../../src/core/database.js';

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? '';

export async function emptyDatabase(): Promise<Database> {
  // These tests erase every table, so refuse anything that is not clearly a test database.
  if (!/test/i.test(new URL(TEST_DATABASE_URL).pathname)) {
    throw new Error('The name of the test database must contain "test"');
  }
  const db = createDatabase(TEST_DATABASE_URL);
  const tables = await db.$queryRaw<Array<{ name: string }>>`
    SELECT quote_ident(tablename) AS name FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await db.$executeRawUnsafe(
    `TRUNCATE ${tables.map(({ name }) => name).join(', ')} RESTART IDENTITY CASCADE`,
  );
  return db;
}
