// Applies src/db/migrations to DATABASE_URL. Works through Supabase's transaction pooler (prepare:false).
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');
const sql = postgres(url, { prepare: false, max: 1, onnotice: () => {} });
try {
  await migrate(drizzle(sql), { migrationsFolder: 'src/db/migrations' });
  console.log('migrations applied');
} finally {
  await sql.end();
}
