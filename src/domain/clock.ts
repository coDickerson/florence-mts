import { eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { households } from '@/db/schema';

/**
 * Case time runs in real time by default, so nothing arrives while Dana is mid-conversation;
 * the demo skips ahead with fast-forward. SIM_SPEED=60 makes offices answer within real minutes.
 */
export const SIM_SPEED = Math.max(1, Number(process.env.SIM_SPEED ?? 1));

/**
 * Case time for any real instant, given the sandbox start and its fast-forwards (real time, amount).
 * Fast-forwards made before they were logged are treated as having happened at the start.
 */
export function caseTimeAt(start: Date, totalOffsetMs: number, skips: { at: Date; ms: number }[]) {
  const logged = skips.reduce((s, x) => s + x.ms, 0);
  const base = totalOffsetMs - logged;
  return (t: Date) =>
    new Date(
      start.getTime() + Math.max(0, t.getTime() - start.getTime()) * SIM_SPEED + base + skips.filter((x) => x.at <= t).reduce((s, x) => s + x.ms, 0),
    );
}

/** The household's simulated "now": accelerated time since the sandbox was created, plus any fast-forward. */
export async function simNow(db: Db, householdId: string): Promise<Date> {
  const [h] = await db
    .select({ offset: households.simClockOffsetMs, createdAt: households.createdAt })
    .from(households)
    .where(eq(households.id, householdId));
  if (!h) throw new Error('household not found');
  const elapsed = Math.max(0, Date.now() - h.createdAt.getTime());
  return new Date(h.createdAt.getTime() + elapsed * SIM_SPEED + Number(h.offset));
}
