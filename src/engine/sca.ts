import { and, eq, inArray } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { candidates, careCases, criterionChecks, drafts, ledgerEntries, providers } from '@/db/schema';
import { createDraft } from '@/domain/drafts';
import type { HouseholdRecord } from '@/domain/types';
import { scaText, type ScaLogRow } from './templates';

const TERMINAL_FAIL = ['ineligible', 'unreachable', 'dropped'];
const STILL_GOING = ['discovered', 'inquiring', 'awaiting_reply', 'eligible', 'waitlisted', 'slot_offered', 'booking_requested', 'booked'];

/** Builds the verification log the plan needs: every office contacted, when, and what happened. */
export async function verificationLog(db: Db, h: string, caseId: string): Promise<ScaLogRow[]> {
  const rows = await db
    .select({ c: candidates, name: providers.name })
    .from(candidates)
    .innerJoin(providers, eq(providers.id, candidates.providerId))
    .where(and(eq(candidates.householdId, h), eq(candidates.caseId, caseId)));
  const out: ScaLogRow[] = [];
  for (const { c, name } of rows) {
    const [first] = await db
      .select({ sentAt: ledgerEntries.sentAt })
      .from(ledgerEntries)
      .innerJoin(drafts, eq(drafts.id, ledgerEntries.draftId))
      .where(and(eq(ledgerEntries.householdId, h), eq(drafts.candidateId, c.id)))
      .limit(1);
    const refuted = await db
      .select()
      .from(criterionChecks)
      .where(and(eq(criterionChecks.candidateId, c.id), eq(criterionChecks.status, 'refuted')));
    const outcome =
      c.state === 'unreachable'
        ? `no response after ${c.followups} follow-ups`
        : c.state === 'waitlisted'
          ? 'waitlist only'
          : refuted.length
            ? `cannot see him (${refuted.map((x) => x.checkId.replace('base.', '').replace(/_/g, ' ')).join(', ')})`
            : c.state.replace(/_/g, ' ');
    out.push({
      provider: name,
      contactedOn: first ? first.sentAt.toISOString().slice(0, 10) : 'not contacted',
      outcome,
      quote: refuted[0]?.evidenceQuote ?? undefined,
    });
  }
  return out;
}

/** When every in-network option has failed, florence drafts a single-case-agreement request (Dana approves). */
export async function maybeDraftSca(db: Db, h: string, caseId: string, r: HouseholdRecord, now: Date, force = false) {
  const cands = await db.select({ state: candidates.state }).from(candidates).where(eq(candidates.caseId, caseId));
  if (!cands.length) return null;
  const allFailed = cands.every((c) => TERMINAL_FAIL.includes(c.state));
  if (!force && (!allFailed || cands.some((c) => STILL_GOING.includes(c.state)))) return null;
  const existing = await db
    .select({ id: drafts.id })
    .from(drafts)
    .where(and(eq(drafts.caseId, caseId), eq(drafts.kind, 'sca'), inArray(drafts.status, ['pending', 'approved', 'sent'])));
  if (existing.length) return null;
  const [oon] = await db
    .select({ name: providers.name })
    .from(providers)
    .where(and(eq(providers.householdId, h), eq(providers.inNetwork, false)))
    .limit(1);
  const log = await verificationLog(db, h, caseId);
  await createDraft(db, h, {
    caseId,
    kind: 'sca',
    recipientProviderId: null,
    recipientLabel: `${r.plan.name} member services`,
    body: scaText(r, log, oon?.name ?? null),
    declared: ['child_name', 'dob', 'member_id', 'need', 'guardian_contact'],
    authoredBy: 'template',
    now,
    announce: false,
  });
  await db.update(careCases).set({ status: 'sca_pending' }).where(eq(careCases.id, caseId));
  return `None of the in-network neurologists can see Leo. I wrote a request asking your plan to cover an out-of-network specialist (a "single case agreement"), using the record of every office we contacted as evidence. I'll text you the exact request to approve.`;
}
