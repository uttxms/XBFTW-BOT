import { defineConfig } from 'prisma/config';

// `prisma generate` needs no database, so the URL may be absent (for example in a Docker build).
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DATABASE_URL ?? '' },
});
