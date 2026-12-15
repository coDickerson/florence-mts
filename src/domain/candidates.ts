import { and, eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { candidates, eventLog } from '@/db/schema';
import { CANDIDATE_STATES, type CandidateState } from './types';

const BASE: Record<CandidateState, CandidateState[]> = {
  discovered: ['inquiring'],
  inquiring: ['awaiting_reply'],
  awaiting_reply: ['eligible', 'ineligible', 'waitlisted', 'unreachable', 'slot_offered', 'awaiting_reply'],
  eligible: ['slot_offered', 'waitlisted', 'ineligible', 'awaiting_reply'],
  waitlisted: ['slot_offered', 'eligible', 'ineligible', 'awaiting_reply'],
  slot_offered: ['booking_requested', 'eligible', 'waitlisted', 'awaiting_reply'], // back to waiting if the office contradicts itself
  booking_requested: ['booked', 'slot_offered', 'eligible'],
  ineligible: ['awaiting_reply'],
  unreachable: ['awaiting_reply'],
  booked: [],
  dropped: [],
};

/** Any state except booked (and dropped itself) may go to dropped. */
export const ALLOWED_TRANSITIONS: Record<CandidateState, CandidateState[]> = Object.fromEntries(
  CANDIDATE_STATES.map((s) => [s, s === 'booked' || s === 'dropped' ? BASE[s] : [...BASE[s], 'dropped']]),
) as Record<CandidateState, CandidateState[]>;

export type TransitionResult = { ok: true; version: number } | { ok: false; reason: 'not_found' | 'illegal' | 'stale' };

export async function transitionCandidate(
  db: Db,
  householdId: string,
  candidateId: string,
  to: CandidateState,
  expectedVersion?: number,
): Promise<TransitionResult> {
  return db.transaction(async (tx): Promise<TransitionResult> => {
    const [c] = await tx
      .select()
      .from(candidates)
      .where(and(eq(candidates.id, candidateId), eq(candidates.householdId, householdId)))
      .for('update');
    if (!c) return { ok: false, reason: 'not_found' };
    const from = c.state as CandidateState;
    if (!ALLOWED_TRANSITIONS[from].includes(to)) {
      await tx.insert(eventLog).values({
        householdId,
        type: 'candidate_transition_rejected',
        data: { candidateId, from, to },
      });
      return { ok: false, reason: 'illegal' };
    }
    if (expectedVersion !== undefined && expectedVersion !== c.version) return { ok: false, reason: 'stale' };
    const version = c.version + 1;
    await tx.update(candidates).set({ state: to, version, updatedAt: new Date() }).where(eq(candidates.id, c.id));
    await tx.insert(eventLog).values({ householdId, type: 'candidate_transition', data: { candidateId, from, to } });
    return { ok: true, version };
  });
}
