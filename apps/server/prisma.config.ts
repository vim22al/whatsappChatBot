import { defineConfig } from 'prisma/config';

// Prisma 7 does not read .env by itself. Locally the npm scripts load ../../.env;
// in Docker the variables come from the container environment.
// A placeholder URL lets `prisma generate` run during the Docker build (no DB needed).
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url: process.env.DATABASE_URL ?? 'postgresql://placeholder:placeholder@localhost:5432/placeholder',
  },
});
