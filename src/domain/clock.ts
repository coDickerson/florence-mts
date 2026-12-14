import { eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { households } from '@/db/schema';

/** The household's simulated "now" (real time + fast-forward offset). */
export async function simNow(db: Db, householdId: string): Promise<Date> {
  const [h] = await db
    .select({ offset: households.simClockOffsetMs })
    .from(households)
    .where(eq(households.id, householdId));
  if (!h) throw new Error('household not found');
  return new Date(Date.now() + Number(h.offset));
}
