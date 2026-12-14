import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { drizzle as drizzlePostgres } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

let prodDb: Db | undefined;

/** Production/dev database (Supabase via the transaction pooler). Server-only. */
export function getDb(): Db {
  if (!prodDb) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is not set');
    // prepare:false is required by Supabase's transaction pooler.
    const client = postgres(url, { prepare: false, max: 5 });
    prodDb = drizzlePostgres(client, { schema }) as unknown as Db;
  }
  return prodDb;
}

export { schema };
