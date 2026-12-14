import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@/db/client';
import { candidates, careCases, drafts, ledgerEntries, outbox, providers, simReplies } from '@/db/schema';
import { seedHousehold } from '@/db/seed';
import { SimulatedOffice } from '@/adapters/office/simulated';
import {
  approveDraft,
  cancelDraft,
  createDraft,
  dispatchDue,
  editDraft,
  expireDrafts,
  PolicyError,
  type CreateDraftInput,
  APPROVAL_TTL_MS,
  UNDO_WINDOW_MS,
} from '@/domain/drafts';
import { makeTestDb } from './helpers/testDb';

let db: Db;
let h: string;
let caseId: string;
let providerId: string;
let candidateId: string;
const now = new Date('2026-12-14T20:00:00Z');
const channelFor = (tx: Db) => new SimulatedOffice(tx);

beforeEach(async () => {
  db = await makeTestDb();
  h = await seedHousehold(db, { sessionTokenHash: 't' });
  [{ id: caseId }] = await db.select({ id: careCases.id }).from(careCases).where(eq(careCases.householdId, h));
  [{ id: providerId }] = await db
    .select({ id: providers.id })
    .from(providers)
    .where(and(eq(providers.householdId, h), eq(providers.externalId, 'p-okafor')));
  [{ id: candidateId }] = await db
    .insert(candidates)
    .values({ householdId: h, caseId, providerId, state: 'awaiting_reply' })
    .returning({ id: candidates.id });
});

const base = (over: Partial<CreateDraftInput> = {}): CreateDraftInput => ({
  caseId,
  candidateId,
  kind: 'inquiry',
  recipientProviderId: providerId,
  recipientLabel: 'Dr. Okafor',
  body: 'Hi, florence here for a family. Are you taking new pediatric neurology patients (age 7, epilepsy) on Golden Bay Health Plan (Medi-Cal)?',
  declared: ['need', 'age', 'plan_name'],
  authoredBy: 'template',
  now,
  ...over,
});

const explicit = () => createDraft(db, h, base({ kind: 'share_info', body: "Leo's DOB is 2019-03-14.", declared: ['child_name', 'dob'] }));

describe('drafts, approvals, outbox', () => {
  it('standing inquiry is queued without asking Dana', async () => {
    const d = await createDraft(db, h, base());
    expect(d.tier).toBe('standing');
    expect(await db.select().from(outbox).where(eq(outbox.draftId, d.id))).toHaveLength(1);
  });

  it('anything with Leo’s info waits for approval', async () => {
    const d = await explicit();
    expect(d.tier).toBe('explicit');
    expect(d.status).toBe('pending');
    expect(await db.select().from(outbox).where(eq(outbox.draftId, d.id))).toHaveLength(0);
  });

  it('model-written text never uses standing permission', async () => {
    const d = await createDraft(db, h, base({ authoredBy: 'model' }));
    expect(d.tier).toBe('explicit');
  });

  it('forbidden recipient throws', async () => {
    const [marsh] = await db
      .select({ id: providers.id })
      .from(providers)
      .where(and(eq(providers.householdId, h), eq(providers.externalId, 'p-marsh')));
    // provider exists but is not a candidate on this case
    await expect(
      createDraft(db, h, base({ candidateId: null, recipientProviderId: marsh.id })),
    ).rejects.toBeInstanceOf(PolicyError);
    // another household's case
    const h2 = await seedHousehold(db, { sessionTokenHash: 'x2' });
    await expect(createDraft(db, h2, base())).rejects.toBeInstanceOf(PolicyError);
  });

  it('double approve is idempotent', async () => {
    const d = await explicit();
    const a = { draftId: d.id, version: d.version, bodyHash: d.bodyHash, via: 'button' as const, now };
    expect(await approveDraft(db, h, a)).toEqual({ ok: true, draftId: d.id });
    expect(await approveDraft(db, h, a)).toMatchObject({ ok: false, reason: 'not_pending' });
    expect(await db.select().from(outbox).where(eq(outbox.draftId, d.id))).toHaveLength(1);
  });

  it('concurrent approve yields one outbox row', async () => {
    const d = await explicit();
    const a = { draftId: d.id, version: d.version, bodyHash: d.bodyHash, via: 'button' as const, now };
    const results = await Promise.allSettled([approveDraft(db, h, a), approveDraft(db, h, a), approveDraft(db, h, a)]);
    const oks = results.filter((r) => r.status === 'fulfilled' && r.value.ok);
    expect(oks).toHaveLength(1);
    expect(await db.select().from(outbox).where(eq(outbox.draftId, d.id))).toHaveLength(1);
  });

  it('approval of old version rejected', async () => {
    const d = await explicit();
    const edited = await editDraft(db, h, d.id, "Leo's date of birth is 2019-03-14.", d.version, now);
    expect(edited.version).toBe(2);
    const r = await approveDraft(db, h, { draftId: d.id, version: d.version, bodyHash: d.bodyHash, via: 'button', now });
    expect(r).toMatchObject({ ok: false, reason: 'stale_version' });
  });

  it('hash mismatch rejected', async () => {
    const d = await explicit();
    const r = await approveDraft(db, h, { draftId: d.id, version: d.version, bodyHash: 'nope', via: 'button', now });
    expect(r).toMatchObject({ ok: false, reason: 'hash_mismatch' });
  });

  it('expired draft rejected', async () => {
    const d = await explicit();
    const later = new Date(now.getTime() + APPROVAL_TTL_MS + 3600_000);
    const r = await approveDraft(db, h, { draftId: d.id, version: d.version, bodyHash: d.bodyHash, via: 'button', now: later });
    expect(r).toMatchObject({ ok: false, reason: 'expired' });
    expect(await expireDrafts(db, h, later)).toEqual([]); // already marked
  });

  it('another household cannot approve', async () => {
    const d = await explicit();
    const h2 = await seedHousehold(db, { sessionTokenHash: 'other' });
    const r = await approveDraft(db, h2, { draftId: d.id, version: d.version, bodyHash: d.bodyHash, via: 'button', now });
    expect(r).toMatchObject({ ok: false, reason: 'not_found' });
  });

  it('dispatch twice sends once and writes one ledger entry', async () => {
    const d = await createDraft(db, h, base());
    expect(await dispatchDue(db, h, now, channelFor)).toBe(1);
    expect(await dispatchDue(db, h, now, channelFor)).toBe(0);
    const ledger = await db.select().from(ledgerEntries).where(eq(ledgerEntries.draftId, d.id));
    expect(ledger).toHaveLength(1);
    expect(ledger[0].basis).toBe('standing');
    expect(await db.select().from(simReplies).where(eq(simReplies.householdId, h))).toHaveLength(1);
    const [sent] = await db.select().from(drafts).where(eq(drafts.id, d.id));
    expect(sent.status).toBe('sent');
  });

  it('cancel after send reports alreadySent', async () => {
    const d = await createDraft(db, h, base());
    await dispatchDue(db, h, now, channelFor);
    expect(await cancelDraft(db, h, d.id, now)).toMatchObject({ ok: false, alreadySent: true });
  });

  it('cancel before dispatch stops the send', async () => {
    const d = await createDraft(db, h, base());
    expect(await cancelDraft(db, h, d.id, now)).toMatchObject({ ok: true });
    expect(await dispatchDue(db, h, now, channelFor)).toBe(0);
  });
});

describe('undo-send', () => {
  it('an approved message is held for the undo window, then sent once', async () => {
    const d = await explicit();
    await approveDraft(db, h, { draftId: d.id, version: d.version, bodyHash: d.bodyHash, via: 'button', now });
    expect(await dispatchDue(db, h, new Date(now.getTime() + UNDO_WINDOW_MS - 1000), channelFor)).toBe(0);
    expect(await dispatchDue(db, h, new Date(now.getTime() + UNDO_WINDOW_MS + 1000), channelFor)).toBe(1);
    expect(await dispatchDue(db, h, new Date(now.getTime() + 2 * UNDO_WINDOW_MS), channelFor)).toBe(0);
  });

  it('undo inside the window means nothing is ever sent', async () => {
    const d = await explicit();
    await approveDraft(db, h, { draftId: d.id, version: d.version, bodyHash: d.bodyHash, via: 'text', now });
    expect((await cancelDraft(db, h, d.id, now)).ok).toBe(true);
    expect(await dispatchDue(db, h, new Date(now.getTime() + 10 * UNDO_WINDOW_MS), channelFor)).toBe(0);
    expect((await db.select().from(ledgerEntries).where(eq(ledgerEntries.draftId, d.id))).length).toBe(0);
  });
});
