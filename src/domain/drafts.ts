import { createHash } from 'node:crypto';
import { and, eq, lt, lte } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { SIM_SPEED } from './clock';
import { approvals, candidates, careCases, drafts, eventLog, ledgerEntries, messages, outbox } from '@/db/schema';
import { sharedList } from './disclosure-labels';
import type { OfficeChannel } from '@/adapters/office/types';
import { computeTier } from './consent';
import { getRecord } from './memory';
import type { ApproveResult, DisclosureField, DraftKind } from './types';

/** Real seconds Dana has to take back an approved message before it goes out. */
export const UNDO_WINDOW_MS = 30_000;
export const APPROVAL_TTL_MS = 72 * 3600_000; // simulated time (~72 real minutes at demo speed)

export type Draft = typeof drafts.$inferSelect;

const joinList = (xs: string[]) => (xs.length < 3 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')}, and ${xs.at(-1)}`);

/**
 * Approval happens in the thread, like texting: florence sends Dana the exact message and what it shares,
 * and she answers by text. The text shown is the exact text that will be sent (same version she approves).
 */
export function approvalAsk(d: Pick<Draft, 'recipientLabel' | 'body' | 'disclosed' | 'version' | 'kind'>): string {
  const to = d.recipientLabel.split(',')[0].trim();
  const shared = sharedList(d.disclosed);
  const what = d.kind === 'sca' ? 'this request to your plan' : `this to ${to}`;
  const lead = d.version > 1 ? `Here's the updated message for ${to}.` : `Before I send ${what}, I need your OK.`;
  return [
    `${lead}${shared.length ? ` It shares ${joinList(shared)}.` : ''}`,
    `"${d.body}"`,
    `Reply "yes" to send it, tell me what to change, or say "don't send".`,
  ].join('\n\n');
}

/** Texts Dana any waiting draft she hasn't been asked about yet (the engine calls this after its update). */
export async function postMissingAsks(db: Db, householdId: string) {
  const pend = await db.select().from(drafts).where(and(eq(drafts.householdId, householdId), eq(drafts.status, 'pending')));
  if (!pend.length) return;
  const asked = await db
    .select({ meta: messages.meta })
    .from(messages)
    .where(and(eq(messages.householdId, householdId), eq(messages.author, 'florence')));
  const done = new Set(
    asked
      .map((m) => m.meta as { kind?: string; draftId?: string; version?: number } | null)
      .filter((m) => m?.kind === 'approval_ask')
      .map((m) => `${m!.draftId}:${m!.version}`),
  );
  for (const d of pend.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()))
    if (!done.has(`${d.id}:${d.version}`)) await db.transaction((tx) => postApprovalAsk(tx, householdId, d));
}

async function postApprovalAsk(tx: Parameters<Parameters<Db['transaction']>[0]>[0], householdId: string, d: Draft) {
  await tx.insert(messages).values({
    householdId,
    thread: 'parent',
    direction: 'out',
    author: 'florence',
    body: approvalAsk(d),
    meta: { kind: 'approval_ask', draftId: d.id, version: d.version },
  });
}

export class PolicyError extends Error {
  constructor(
    public code: 'forbidden' | 'not_found' | 'not_pending' | 'stale_version',
    public reasons: string[] = [],
  ) {
    super(`${code}${reasons.length ? `: ${reasons.join('; ')}` : ''}`);
  }
}

export const hashBody = (body: string) => createHash('sha256').update(body, 'utf8').digest('hex');

export interface CreateDraftInput {
  caseId: string;
  candidateId?: string | null;
  kind: DraftKind;
  recipientProviderId?: string | null;
  recipientLabel: string;
  body: string;
  declared: DisclosureField[];
  /** Only 'template' text (built by code from check packs) can use standing permission. */
  authoredBy: 'template' | 'model';
  now: Date;
  /** false: the caller posts the approval text later (the engine sends it after its update). */
  announce?: boolean;
}

/**
 * Creates a draft. Code computes the consent tier:
 *  - forbidden → throws PolicyError (and logs)
 *  - standing  → approved under standing permission + queued for sending, same transaction
 *  - explicit  → pending until Dana approves this exact version
 */
export async function createDraft(db: Db, householdId: string, input: CreateDraftInput): Promise<Draft> {
  const record = await getRecord(db, householdId);
  const recipientAllowed = await isRecipientAllowed(db, householdId, input);
  const { tier, reasons, detected } = computeTier({
    body: input.body,
    kind: input.kind,
    recipientAllowed,
    declared: input.declared,
    authoredBy: input.authoredBy,
    record,
  });

  if (tier === 'forbidden') {
    await db.insert(eventLog).values({
      householdId,
      type: 'draft_forbidden',
      data: { kind: input.kind, recipient: input.recipientLabel, reasons },
    });
    throw new PolicyError('forbidden', reasons);
  }

  const bodyHash = hashBody(input.body);
  return db.transaction(async (tx) => {
    const [d] = await tx
      .insert(drafts)
      .values({
        householdId,
        caseId: input.caseId,
        candidateId: input.candidateId ?? null,
        kind: input.kind,
        recipientProviderId: input.recipientProviderId ?? null,
        recipientLabel: input.recipientLabel,
        body: input.body,
        bodyHash,
        disclosed: detected,
        tier,
        tierReasons: reasons,
        status: tier === 'standing' ? 'approved' : 'pending',
        expiresAt: tier === 'standing' ? null : new Date(input.now.getTime() + APPROVAL_TTL_MS),
      })
      .returning();
    if (tier === 'standing') {
      await tx.insert(approvals).values({ householdId, draftId: d.id, version: d.version, bodyHash, via: 'standing' });
      await tx.insert(outbox).values({ householdId, draftId: d.id, sendAfter: input.now });
    } else if (input.announce !== false) {
      await postApprovalAsk(tx, householdId, d);
    }
    await tx.insert(eventLog).values({
      householdId,
      type: 'draft_created',
      data: { draftId: d.id, kind: d.kind, tier, reasons },
    });
    return d;
  });
}

/**
 * Recipient policy, decided from the database (never from the caller or the model):
 * the case and candidate must belong to this household, and the recipient must be a provider
 * that is a candidate on this case. SCA requests go to the household's plan (no provider id).
 */
async function isRecipientAllowed(db: Db, householdId: string, input: CreateDraftInput): Promise<boolean> {
  const [c] = await db
    .select({ id: careCases.id })
    .from(careCases)
    .where(and(eq(careCases.id, input.caseId), eq(careCases.householdId, householdId)));
  if (!c) return false;
  if (input.candidateId) {
    const [cand] = await db
      .select({ providerId: candidates.providerId })
      .from(candidates)
      .where(
        and(eq(candidates.id, input.candidateId), eq(candidates.householdId, householdId), eq(candidates.caseId, c.id)),
      );
    if (!cand) return false;
    if (input.recipientProviderId && cand.providerId !== input.recipientProviderId) return false;
  }
  if (input.kind === 'sca') return !input.recipientProviderId;
  if (!input.recipientProviderId) return false;
  const [onCase] = await db
    .select({ id: candidates.id })
    .from(candidates)
    .where(
      and(
        eq(candidates.householdId, householdId),
        eq(candidates.caseId, c.id),
        eq(candidates.providerId, input.recipientProviderId),
      ),
    );
  return !!onCase;
}

/** Dana (or florence on her instruction) changes the text. New version; approvals of older versions are void. */
export async function editDraft(
  db: Db,
  householdId: string,
  draftId: string,
  body: string,
  expectedVersion: number,
  now: Date,
): Promise<Draft> {
  const record = await getRecord(db, householdId);
  return db.transaction(async (tx) => {
    const [d] = await tx
      .select()
      .from(drafts)
      .where(and(eq(drafts.id, draftId), eq(drafts.householdId, householdId)))
      .for('update');
    if (!d) throw new PolicyError('not_found');
    if (d.status !== 'pending') throw new PolicyError('not_pending');
    if (d.version !== expectedVersion) throw new PolicyError('stale_version');
    const { detected, reasons } = computeTier({
      body,
      kind: d.kind as DraftKind,
      recipientAllowed: true,
      declared: (d.disclosed as DisclosureField[]) ?? [], // never shrink what was declared
      record,
    });
    const [updated] = await tx
      .update(drafts)
      .set({
        body,
        bodyHash: hashBody(body),
        disclosed: detected,
        tierReasons: reasons,
        tier: 'explicit', // an edited draft always goes back to Dana
        version: d.version + 1,
        expiresAt: new Date(now.getTime() + APPROVAL_TTL_MS),
        updatedAt: now,
        contentAt: new Date(),
      })
      .where(eq(drafts.id, d.id))
      .returning();
    await tx.insert(eventLog).values({
      householdId,
      type: 'draft_edited',
      data: { draftId, fromVersion: d.version, toVersion: updated.version },
    });
    await postApprovalAsk(tx, householdId, updated);
    return updated;
  });
}

/**
 * Dana approves exactly what she saw. One transaction; the row lock serializes concurrent taps,
 * and the unique (draft_id, version) on approval and (draft_id) on outbox make duplicates impossible.
 */
export async function approveDraft(
  db: Db,
  householdId: string,
  a: { draftId: string; version: number; bodyHash: string; via: 'button' | 'text'; guardianId?: string; now: Date },
): Promise<ApproveResult> {
  return db.transaction(async (tx) => {
    const [d] = await tx
      .select()
      .from(drafts)
      .where(and(eq(drafts.id, a.draftId), eq(drafts.householdId, householdId)))
      .for('update');
    if (!d) return { ok: false, reason: 'not_found' } as const;
    if (d.status === 'sent') return { ok: false, reason: 'already_sent' } as const;
    if (d.status !== 'pending') return { ok: false, reason: 'not_pending' } as const;
    if (d.expiresAt && d.expiresAt.getTime() <= a.now.getTime()) {
      await tx.update(drafts).set({ status: 'expired', updatedAt: a.now }).where(eq(drafts.id, d.id));
      return { ok: false, reason: 'expired' } as const;
    }
    if (d.version !== a.version) return { ok: false, reason: 'stale_version' } as const;
    if (d.bodyHash !== a.bodyHash) return { ok: false, reason: 'hash_mismatch' } as const;

    await tx.insert(approvals).values({
      householdId,
      draftId: d.id,
      version: d.version,
      bodyHash: d.bodyHash,
      via: a.via,
      guardianId: a.guardianId ?? null,
    });
    await tx.update(drafts).set({ status: 'approved', updatedAt: a.now }).where(eq(drafts.id, d.id));
    // Undo window: held for 30 real seconds (in case-clock units, which can run faster than real time).
    await tx.insert(outbox).values({ householdId, draftId: d.id, sendAfter: new Date(a.now.getTime() + UNDO_WINDOW_MS * SIM_SPEED) });
    await tx.insert(eventLog).values({
      householdId,
      type: 'draft_approved',
      data: { draftId: d.id, version: d.version, via: a.via },
    });
    return { ok: true, draftId: d.id } as const;
  });
}

export async function rejectDraft(db: Db, householdId: string, draftId: string, now: Date) {
  return db.transaction(async (tx) => {
    const [d] = await tx
      .select()
      .from(drafts)
      .where(and(eq(drafts.id, draftId), eq(drafts.householdId, householdId)))
      .for('update');
    if (!d) return { ok: false as const, reason: 'not_found' as const };
    if (d.status !== 'pending') return { ok: false as const, reason: 'not_pending' as const };
    await tx.update(drafts).set({ status: 'rejected', updatedAt: now }).where(eq(drafts.id, d.id));
    await tx.insert(eventLog).values({ householdId, type: 'draft_rejected', data: { draftId } });
    return { ok: true as const };
  });
}

/** Stop something florence was going to send. If it already went out, say so honestly. */
export async function cancelDraft(db: Db, householdId: string, draftId: string, now: Date) {
  return db.transaction(async (tx) => {
    const [d] = await tx
      .select()
      .from(drafts)
      .where(and(eq(drafts.id, draftId), eq(drafts.householdId, householdId)))
      .for('update');
    if (!d) return { ok: false as const, alreadySent: false, reason: 'not_found' as const };
    if (d.status === 'sent') return { ok: false as const, alreadySent: true, reason: 'already_sent' as const };
    if (!['pending', 'approved'].includes(d.status))
      return { ok: false as const, alreadySent: false, reason: 'not_pending' as const };
    await tx
      .update(outbox)
      .set({ status: 'cancelled' })
      .where(and(eq(outbox.draftId, d.id), eq(outbox.status, 'queued')));
    await tx.update(drafts).set({ status: 'cancelled', updatedAt: now }).where(eq(drafts.id, d.id));
    await tx.insert(eventLog).values({ householdId, type: 'draft_cancelled', data: { draftId } });
    return { ok: true as const, alreadySent: false };
  });
}

export async function expireDrafts(db: Db, householdId: string, now: Date): Promise<string[]> {
  const rows = await db
    .update(drafts)
    .set({ status: 'expired', updatedAt: now })
    .where(and(eq(drafts.householdId, householdId), eq(drafts.status, 'pending'), lt(drafts.expiresAt, now)))
    .returning({ id: drafts.id });
  return rows.map((r) => r.id);
}

/**
 * Sends queued outbox rows that are due. Each row is one transaction: lock → deliver → mark sent →
 * ledger entry. The simulated channel writes inside the same transaction, so delivery is exactly-once.
 * A real channel (email/fax) is at-least-once and must dedupe on draftId (documented in FAILURE_MODES).
 */
export async function dispatchDue(
  db: Db,
  householdId: string,
  now: Date,
  channelFor: (tx: Db) => OfficeChannel,
): Promise<number> {
  const due = await db
    .select({ id: outbox.id })
    .from(outbox)
    .where(and(eq(outbox.householdId, householdId), eq(outbox.status, 'queued'), lte(outbox.sendAfter, now)));
  let sent = 0;
  for (const { id } of due) {
    const didSend = await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(outbox)
        .where(and(eq(outbox.id, id), eq(outbox.householdId, householdId), eq(outbox.status, 'queued')))
        .for('update', { skipLocked: true });
      if (!row) return false; // someone else got it
      const [d] = await tx
        .select()
        .from(drafts)
        .where(and(eq(drafts.id, row.draftId), eq(drafts.householdId, householdId)));
      if (!d || d.status !== 'approved') {
        await tx.update(outbox).set({ status: 'cancelled' }).where(eq(outbox.id, id));
        return false;
      }
      if (d.kind !== 'sca' && d.recipientProviderId) {
        await channelFor(tx as unknown as Db).send({
          householdId,
          providerId: d.recipientProviderId,
          draftId: d.id,
          body: d.body,
          now,
        });
      }
      await tx.update(outbox).set({ status: 'sent', sentAt: now, attempts: row.attempts + 1 }).where(eq(outbox.id, id));
      await tx.update(drafts).set({ status: 'sent', updatedAt: now }).where(eq(drafts.id, d.id));
      const [appr] = await tx.select().from(approvals).where(eq(approvals.draftId, d.id));
      await tx.insert(ledgerEntries).values({
        householdId,
        draftId: d.id,
        recipientLabel: d.recipientLabel,
        body: d.body,
        disclosed: d.disclosed,
        basis: appr?.via === 'standing' ? 'standing' : 'approved',
        sentAt: now,
      });
      if (d.candidateId) {
        await tx
          .update(candidates)
          .set({ lastOutboundAt: now, updatedAt: now })
          .where(and(eq(candidates.id, d.candidateId), eq(candidates.householdId, householdId)));
      }
      return true;
    });
    if (didSend) sent++;
  }
  return sent;
}
