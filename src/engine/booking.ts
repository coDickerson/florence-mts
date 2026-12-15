import { and, eq, inArray } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { candidates, drafts, providers } from '@/db/schema';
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
  if (!slot) throw new BookingError('that office has not offered a time yet');
  if (row.c.state === 'booking_requested') {
    // A booking request already exists. If it's still live, don't make a second one. If it went nowhere
    // (Dana rejected it, undid it, or it expired), the slot is open to request again.
    const live = await db
      .select({ id: drafts.id })
      .from(drafts)
      .where(and(eq(drafts.candidateId, candidateId), eq(drafts.kind, 'book'), inArray(drafts.status, ['pending', 'approved', 'sent'])));
    if (live.length) throw new BookingError('a booking request for this office already exists (waiting for approval, sending, or sent)');
  } else if (row.c.state !== 'slot_offered') throw new BookingError('that office has not offered a time yet');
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
  if (row.c.state !== 'booking_requested') await transitionCandidate(db, h, candidateId, 'booking_requested', row.c.version);
  return d;
}
