import { defineConfig } from 'prisma/config';

// Prisma 7 no longer reads .env by itself; load it when there is one (local development).
try {
  process.loadEnvFile();
} catch {
  // No .env: the environment provides DATABASE_URL (containers, CI).
}

const url = process.env['DATABASE_URL'];
const shadowDatabaseUrl = process.env['SHADOW_DATABASE_URL'];

export default defineConfig({
  // SQLite for tests and local development; the containers and CI pass --schema=prisma/schema.postgresql.prisma.
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  // Only commands that connect need these; generate and migrate diff between files do not.
  datasource: { ...(url ? { url } : {}), ...(shadowDatabaseUrl ? { shadowDatabaseUrl } : {}) },
});
