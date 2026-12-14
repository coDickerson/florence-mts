import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { drizzle as drizzlePostgres } from 'drizzle-orm/postgres-js';
import path from 'node:path';
import postgres from 'postgres';
import * as schema from './schema';

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

let dbPromise: Promise<Db> | undefined;

/**
 * Server-only database handle.
 * - DATABASE_URL set → Postgres (Supabase transaction pooler in prod).
 * - Not set, outside production → embedded Postgres (PGlite) in ./.pglite with migrations applied,
 *   so `pnpm dev` works with zero setup.
 */
export function getDb(): Promise<Db> {
  dbPromise ??= open();
  return dbPromise;
}

async function open(): Promise<Db> {
  const url = process.env.DATABASE_URL;
  if (url) {
    const client = postgres(url, { prepare: false, max: 5 }); // prepare:false required by the pooler
    return drizzlePostgres(client, { schema }) as unknown as Db;
  }
  if (process.env.NODE_ENV === 'production') throw new Error('DATABASE_URL is not set');
  const { PGlite } = await import('@electric-sql/pglite');
  const { drizzle } = await import('drizzle-orm/pglite');
  const { migrate } = await import('drizzle-orm/pglite/migrator');
  const db = drizzle(new PGlite(path.join(process.cwd(), '.pglite')), { schema });
  await migrate(db, { migrationsFolder: path.join(process.cwd(), 'src/db/migrations') });
  return db as unknown as Db;
}

export { schema };
