import { isDeepStrictEqual } from 'node:util';
import { and, eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { candidates, criterionChecks, eventLog, messages } from '@/db/schema';
import type { CriterionStatus } from './types';

const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[‘’‛]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐-―−]/g, '-')
    // Punctuation isn't evidence: "yes, we're taking" quotes "yes we're taking". Words must still match exactly.
    .replace(/[^\p{L}\p{N}'\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export function verifyQuote(messageBody: string, quote: string): boolean {
  const q = normalize(quote);
  return q.length >= 8 && normalize(messageBody).includes(q);
}

export async function recordFinding(
  db: Db,
  householdId: string,
  f: { candidateId: string; checkId: string; value: unknown; messageId: string; quote: string },
): Promise<{ status: CriterionStatus; accepted: boolean }> {
  return db.transaction(async (tx) => {
    const [cand] = await tx
      .select()
      .from(candidates)
      .where(and(eq(candidates.id, f.candidateId), eq(candidates.householdId, householdId)));
    const [existing] = cand
      ? await tx
          .select()
          .from(criterionChecks)
          .where(and(eq(criterionChecks.householdId, householdId), eq(criterionChecks.candidateId, f.candidateId), eq(criterionChecks.checkId, f.checkId)))
      : [];
    const current = (existing?.status ?? 'unknown') as CriterionStatus;

    const [msg] = await tx
      .select()
      .from(messages)
      .where(and(eq(messages.id, f.messageId), eq(messages.householdId, householdId)));
    const valid =
      cand &&
      msg &&
      msg.thread === 'office' &&
      msg.direction === 'in' &&
      msg.providerId === cand.providerId &&
      verifyQuote(msg.body, f.quote);
    if (!valid) {
      await tx.insert(eventLog).values({
        householdId,
        type: 'evidence_rejected',
        data: { candidateId: f.candidateId, checkId: f.checkId, messageId: f.messageId, quote: f.quote },
      });
      return { status: current, accepted: false };
    }

    let status: CriterionStatus = f.value === false ? 'refuted' : 'confirmed';
    let value: unknown = f.value;
    if (existing && (existing.status === 'confirmed' || existing.status === 'refuted')) {
      if (!isDeepStrictEqual(existing.value, f.value)) {
        status = 'conflicting';
        value = { previous: existing.value, latest: f.value };
      }
    } else if (existing?.status === 'conflicting') {
      status = 'conflicting';
      const prev = existing.value as { latest?: unknown } | null;
      value = { previous: prev?.latest, latest: f.value };
    }
    const row = {
      status,
      value,
      evidenceMessageId: f.messageId,
      evidenceQuote: f.quote,
      checkedAt: new Date(),
    };
    if (existing) {
      await tx.update(criterionChecks).set(row).where(eq(criterionChecks.id, existing.id));
    } else {
      await tx.insert(criterionChecks).values({ householdId, candidateId: f.candidateId, checkId: f.checkId, ...row });
    }
    return { status, accepted: true };
  });
}

/** Directory claim. Never downgrades confirmed/refuted/conflicting. */
export async function setClaimed(
  db: Db,
  householdId: string,
  candidateId: string,
  checkId: string,
  value: unknown,
): Promise<void> {
  await db.transaction(async (tx) => {
    const [owned] = await tx
      .select({ id: candidates.id })
      .from(candidates)
      .where(and(eq(candidates.id, candidateId), eq(candidates.householdId, householdId)));
    if (!owned) throw new Error('candidate not found');
    const [existing] = await tx
      .select()
      .from(criterionChecks)
      .where(
        and(
          eq(criterionChecks.householdId, householdId),
          eq(criterionChecks.candidateId, candidateId),
          eq(criterionChecks.checkId, checkId),
        ),
      );
    if (!existing) {
      await tx.insert(criterionChecks).values({ householdId, candidateId, checkId, status: 'claimed', value });
    } else if (existing.status === 'unknown' || existing.status === 'claimed') {
      await tx.update(criterionChecks).set({ status: 'claimed', value }).where(eq(criterionChecks.id, existing.id));
    }
  });
}
