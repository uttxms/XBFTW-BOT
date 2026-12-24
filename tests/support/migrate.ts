import { execFileSync } from 'node:child_process';
import pg from 'pg';
import type { TestProject } from 'vitest/node';

/** Applies the real migrations to the test database, and gives every test process a copy of its own. */
export default async function setup(project: TestProject): Promise<void> {
  const url = process.env.TEST_DATABASE_URL;
  // Without this, a mistake in the workflow would skip most tests and still pass.
  if (!url && process.env.CI) throw new Error('TEST_DATABASE_URL must be set in CI');
  if (!url) {
    console.warn('TEST_DATABASE_URL is not set, so the tests in tests/scenarios are skipped.');
    return;
  }
  const name = new URL(url).pathname.slice(1);
  // These tests erase every table, so refuse anything that is not clearly a test database.
  if (!/^\w*test\w*$/i.test(name)) throw new Error('The name of the test database must contain "test"');
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
  });

  const admin = new URL(url);
  admin.pathname = '/postgres';
  const client = new pg.Client({ connectionString: admin.href });
  await client.connect();
  try {
    for (let worker = 1; worker <= project.config.maxWorkers; worker++) {
      await client.query(`DROP DATABASE IF EXISTS "${name}_${worker}" WITH (FORCE)`);
      await client.query(`CREATE DATABASE "${name}_${worker}" TEMPLATE "${name}"`);
    }
  } finally {
    await client.end();
  }
}
