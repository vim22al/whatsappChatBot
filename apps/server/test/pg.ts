/**
 * Real PostgreSQL for integration tests without Docker: PGlite (Postgres compiled to WASM)
 * behind a socket server, with all Prisma migrations applied. One in-memory DB per test file.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { createDb, type Db } from '../src/db.js';

const migrationsDir = join(import.meta.dirname, '..', 'prisma', 'migrations');

export interface TestDb {
  url: string;
  db: Db;
  stop(): Promise<void>;
}

export async function startTestDb(): Promise<TestDb> {
  const pg = await PGlite.create();
  const dirs = readdirSync(migrationsDir)
    .filter((d) => statSync(join(migrationsDir, d)).isDirectory())
    .sort();
  for (const d of dirs) await pg.exec(readFileSync(join(migrationsDir, d, 'migration.sql'), 'utf8'));

  let server: PGLiteSocketServer | undefined;
  let port = 0;
  for (let attempt = 0; attempt < 5 && !server; attempt++) {
    port = 20_000 + Math.floor(Math.random() * 30_000);
    const s = new PGLiteSocketServer({ db: pg, port, host: '127.0.0.1', maxConnections: 10 });
    try {
      await s.start();
      server = s;
    } catch {
      /* port in use, try another */
    }
  }
  if (!server) throw new Error('could not start PGlite socket server');

  const url = `postgresql://postgres:postgres@127.0.0.1:${port}/postgres?sslmode=disable`;
  const db = createDb(url);
  return {
    url,
    db,
    async stop() {
      await db.$disconnect();
      await server.stop();
      await pg.close();
    },
  };
}
