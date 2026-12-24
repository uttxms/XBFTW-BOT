import { createDatabase, type Database } from '../../src/core/database.js';

/** The copy that belongs to this test process. Empty when no test database is set. */
export const TEST_DATABASE_URL = ((base) => {
  if (!base) return '';
  const url = new URL(base);
  url.pathname += `_${process.env.VITEST_POOL_ID}`;
  return url.href;
})(process.env.TEST_DATABASE_URL);

export async function emptyDatabase(): Promise<Database> {
  const db = createDatabase(TEST_DATABASE_URL);
  const tables = await db.$queryRaw<Array<{ name: string }>>`
    SELECT quote_ident(tablename) AS name FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await db.$executeRawUnsafe(
    `TRUNCATE ${tables.map(({ name }) => name).join(', ')} RESTART IDENTITY CASCADE`,
  );
  return db;
}
