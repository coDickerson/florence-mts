import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import path from 'node:path';
import type { Db } from '@/db/client';
import * as schema from '@/db/schema';

/** Fresh in-memory Postgres with all migrations applied. */
export async function makeTestDb(): Promise<Db> {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: path.join(process.cwd(), 'src/db/migrations') });
  return db as unknown as Db;
}
