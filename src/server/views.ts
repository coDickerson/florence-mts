import { and, asc, desc, eq, gt, inArray, or } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { approvals, candidates, criterionChecks, drafts, eventLog, households, ledgerEntries, messages, outbox, providers } from '@/db/schema';
import { UNDO_WINDOW_MS } from '@/domain/drafts';
import { checkById, selectChecks } from '@/domain/checks';
import { getRecord } from '@/domain/memory';
import { caseTimeAt, simNow } from '@/domain/clock';
import type { CandidateView, DraftView, LedgerEntryView, MsgView, SyncRes } from '@/lib/api-types';
import { isBusy } from './turns';

const FIELD_LABEL: Record<string, string> = {
  need: 'the care need',
  age: "leo's age",
  plan_name: 'your plan name',
  city: 'your city',
  child_name: "Leo's name",
  dob: 'his date of birth',
  member_id: 'his member ID',
  address: 'your address',
  guardian_contact: 'your name and contact info',
  'dx:autism': 'that Leo is autistic',
  meds: 'his medications',
  records: 'records',
};
const labels = (fields: unknown) =>
  ((fields as string[]) ?? []).filter((f) => !['need', 'age', 'plan_name', 'city'].includes(f)).map((f) => FIELD_LABEL[f] ?? f);

export async function buildSync(db: Db, h: string, after: number): Promise<SyncRes> {
  const msgs = await db
    .select({ m: messages, providerName: providers.name })
    .from(messages)
    .leftJoin(providers, eq(providers.id, messages.providerId))
    .where(and(eq(messages.householdId, h), gt(messages.seq, after), or(eq(messages.thread, 'parent'), eq(messages.direction, 'in'))))
    .orderBy(asc(messages.seq))
    .limit(200);
  const ds = await db
    .select()
    .from(drafts)
    .where(and(eq(drafts.householdId, h), inArray(drafts.status, ['pending', 'approved', 'sent', 'expired', 'rejected', 'cancelled'])))
    .orderBy(desc(drafts.updatedAt))
    .limit(30);
  const record = await getRecord(db, h);
  const checkDefs = selectChecks(record);
  const cands = await db
    .select({ c: candidates, p: providers })
    .from(candidates)
    .innerJoin(providers, eq(providers.id, candidates.providerId))
    .where(eq(candidates.householdId, h))
    .orderBy(asc(providers.distanceMi));
  const checks = await db.select().from(criterionChecks).where(eq(criterionChecks.householdId, h));
  const [{ maxSeq } = { maxSeq: after }] = await db
    .select({ maxSeq: messages.seq })
    .from(messages)
    .where(eq(messages.householdId, h))
    .orderBy(desc(messages.seq))
    .limit(1);

  const [hh] = await db.select({ createdAt: households.createdAt, offset: households.simClockOffsetMs }).from(households).where(eq(households.id, h));
  const skips = await db
    .select({ at: eventLog.createdAt, data: eventLog.data })
    .from(eventLog)
    .where(and(eq(eventLog.householdId, h), eq(eventLog.type, 'fast_forward')));
  const simAt = caseTimeAt(
    hh.createdAt,
    Number(hh.offset),
    skips.map((s) => ({ at: s.at, ms: Number((s.data as { ms?: number }).ms ?? 0) })),
  );
  const messagesOut: MsgView[] = msgs.map(({ m, providerName }) => ({
    seq: m.seq,
    id: m.id,
    clientMsgId: m.clientMsgId ?? undefined,
    thread: m.thread as 'parent' | 'office',
    providerName: providerName ?? undefined,
    author: m.author as MsgView['author'],
    body: m.body,
    createdAt: m.createdAt.toISOString(),
    simAt: simAt(m.createdAt).toISOString(),
    quickReplies: (m.meta as { quickReplies?: MsgView['quickReplies'] } | null)?.quickReplies,
  }));
  // Approved messages still held in the outbox can be undone until 30 real seconds after approval.
  const held = ds.filter((d) => d.status === 'approved' && d.tier !== 'standing').map((d) => d.id);
  const undo = new Map<string, string>();
  if (held.length) {
    const rows = await db
      .select({ draftId: approvals.draftId, at: approvals.createdAt })
      .from(approvals)
      .innerJoin(outbox, and(eq(outbox.draftId, approvals.draftId), eq(outbox.status, 'queued')))
      .where(and(eq(approvals.householdId, h), inArray(approvals.draftId, held)));
    for (const r of rows) undo.set(r.draftId, new Date(r.at.getTime() + UNDO_WINDOW_MS).toISOString());
  }
  const draftsOut: DraftView[] = ds
    .filter((d) => d.tier !== 'standing') // standing inquiries are in the ledger, not cards
    .map((d) => ({
      id: d.id,
      version: d.version,
      bodyHash: d.bodyHash,
      kind: d.kind,
      recipientName: d.recipientLabel,
      body: d.body,
      disclosed: labels(d.disclosed),
      tier: d.tier as DraftView['tier'],
      status: d.status as DraftView['status'],
      expiresAt: d.expiresAt?.toISOString() ?? null,
      undoUntil: undo.get(d.id) ?? null,
    }));
  const candidatesOut: CandidateView[] = cands.map(({ c, p }) => ({
    id: c.id,
    providerId: p.id,
    name: p.name,
    distanceMi: p.distanceMi,
    state: c.state,
    slot: (c.offeredSlots as string[] | null)?.[0] ?? null,
    checks: checkDefs.map((def) => {
      const row = checks.find((x) => x.candidateId === c.id && x.checkId === def.id);
      return {
        id: def.id,
        label: checkById(def.id)?.label ?? def.id,
        importance: def.importance,
        status: (row?.status ?? 'unknown') as CandidateView['checks'][number]['status'],
        value: row?.value == null ? undefined : typeof row.value === 'object' ? JSON.stringify(row.value) : String(row.value),
        quote: row?.evidenceQuote ?? undefined,
        checkedAt: row?.checkedAt?.toISOString(),
      };
    }),
  }));
  return {
    messages: messagesOut,
    drafts: draftsOut,
    candidates: candidatesOut,
    lastSeq: Math.max(after, maxSeq ?? 0),
    simNow: (await simNow(db, h)).toISOString(),
    busy: await isBusy(db, h),
  };
}

export async function buildLedger(db: Db, h: string): Promise<LedgerEntryView[]> {
  const rows = await db.select().from(ledgerEntries).where(eq(ledgerEntries.householdId, h)).orderBy(desc(ledgerEntries.sentAt));
  return rows.map((l) => ({
    id: l.id,
    sentAt: l.sentAt.toISOString(),
    recipientName: l.recipientLabel,
    body: l.body,
    disclosed: labels(l.disclosed),
    basis: l.basis as LedgerEntryView['basis'],
  }));
}
