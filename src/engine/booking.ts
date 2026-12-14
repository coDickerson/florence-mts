import { and, eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { candidates, providers } from '@/db/schema';
import { transitionCandidate } from '@/domain/candidates';
import { simNow } from '@/domain/clock';
import { createDraft, type Draft } from '@/domain/drafts';
import { getRecord } from '@/domain/memory';
import { bookingText } from './templates';

export class BookingError extends Error {}

/** Drafts the booking request for an offered slot. Explicit tier: Dana approves the exact text. */
export async function requestBooking(db: Db, h: string, candidateId: string): Promise<Draft> {
  const [row] = await db
    .select({ c: candidates, name: providers.name })
    .from(candidates)
    .innerJoin(providers, eq(providers.id, candidates.providerId))
    .where(and(eq(candidates.id, candidateId), eq(candidates.householdId, h)));
  if (!row) throw new BookingError('not found');
  const slot = (row.c.offeredSlots as string[])[0];
  if (row.c.state !== 'slot_offered' || !slot) throw new BookingError('that office has not offered a time yet');
  const r = await getRecord(db, h);
  const now = await simNow(db, h);
  const d = await createDraft(db, h, {
    caseId: row.c.caseId,
    candidateId,
    kind: 'book',
    recipientProviderId: row.c.providerId,
    recipientLabel: row.name,
    body: bookingText(r, slot),
    declared: ['child_name', 'dob', 'member_id', 'guardian_contact'],
    authoredBy: 'template',
    now,
  });
  await transitionCandidate(db, h, candidateId, 'booking_requested', row.c.version);
  return d;
}
