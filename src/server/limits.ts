import { and, eq, gte, sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { rateEvents } from '@/db/schema';

export const LIMITS = {
  parent_msg: { max: 30, windowMs: 10 * 60_000 },
  llm_call: { max: 150, windowMs: 60 * 60_000 }, // a full demo run is ~20-30 calls; room for rehearsals
  office_console: { max: 30, windowMs: 10 * 60_000 },
} as const;
export type Bucket = keyof typeof LIMITS;

/** Records one event and reports whether the household is still within its limit. */
export async function hit(db: Db, householdId: string, bucket: Bucket): Promise<boolean> {
  const { max, windowMs } = LIMITS[bucket];
  const since = new Date(Date.now() - windowMs);
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(rateEvents)
    .where(and(eq(rateEvents.householdId, householdId), eq(rateEvents.bucket, bucket), gte(rateEvents.createdAt, since)));
  if (n >= max) return false;
  await db.insert(rateEvents).values({ householdId, bucket });
  return true;
}
