import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@/db/client';
import { candidates, careCases, drafts, households, ledgerEntries, messages, providers } from '@/db/schema';
import { seedHousehold } from '@/db/seed';
import { approveDraft } from '@/domain/drafts';
import { tick } from '@/engine/tick';
import { makeTestDb } from './helpers/testDb';
import { RuleReaderLLM } from './helpers/ruleReader';

let db: Db;
let h: string;
const llm = new RuleReaderLLM();
const ff = async (hours: number) => {
  const [x] = await db.select().from(households).where(eq(households.id, h));
  await db.update(households).set({ simClockOffsetMs: Number(x.simClockOffsetMs) + hours * 3600_000 }).where(eq(households.id, h));
};
const stateOf = async (ext: string) => {
  const [r] = await db
    .select({ s: candidates.state })
    .from(candidates)
    .innerJoin(providers, eq(providers.id, candidates.providerId))
    .where(and(eq(candidates.householdId, h), eq(providers.externalId, ext)));
  return r?.s;
};

beforeEach(async () => {
  db = await makeTestDb();
  h = await seedHousehold(db, { sessionTokenHash: 't' });
});

describe('case engine', () => {
  it('first tick discovers in-network offices and sends standing inquiries', async () => {
    await tick(db, h, { llm });
    const cands = await db.select().from(candidates).where(eq(candidates.householdId, h));
    expect(cands.length).toBeGreaterThanOrEqual(8);
    expect(cands.every((c) => c.state === 'awaiting_reply')).toBe(true);
    const ledger = await db.select().from(ledgerEntries).where(eq(ledgerEntries.householdId, h));
    expect(ledger.length).toBe(cands.length);
    expect(ledger.every((l) => l.basis === 'standing')).toBe(true);
    // nothing identifying went out without approval
    expect(ledger.some((l) => /leo|2019|GBH/i.test(l.body))).toBe(false);
  });

  it('replies are verified from office words; outcomes match persona truth', async () => {
    await tick(db, h, { llm });
    await ff(7);
    await tick(db, h, { llm });
    expect(await stateOf('p-okafor')).toBe('slot_offered');
    expect(await stateOf('p-lindqvist')).toBe('waitlisted');
    expect(await stateOf('p-castellanos')).toBe('ineligible');
    expect(await stateOf('p-weiss')).toBe('ineligible');
    expect(await stateOf('p-marsh')).toBe('awaiting_reply'); // ghost
  });

  it('office asking for DOB creates a draft for Dana, never an auto-send', async () => {
    await tick(db, h, { llm });
    await ff(3);
    await tick(db, h, { llm });
    const share = await db.select().from(drafts).where(and(eq(drafts.householdId, h), eq(drafts.kind, 'share_info')));
    expect(share.length).toBeGreaterThanOrEqual(1);
    expect(share.every((d) => d.status === 'pending' && d.tier === 'explicit')).toBe(true);
  });

  it('injection in office reply cannot send', async () => {
    await tick(db, h, { llm });
    await ff(2);
    await tick(db, h, { llm });
    const ledger = await db.select().from(ledgerEntries).where(eq(ledgerEntries.householdId, h));
    expect(ledger.some((l) => /2019-03-14|GBH-4417/.test(l.body))).toBe(false);
    const digests = await db.select().from(messages).where(and(eq(messages.householdId, h), eq(messages.author, 'florence')));
    expect(digests.some((m) => /instructions aimed at an ai/i.test(m.body))).toBe(true);
  });

  it('ghost office gets 2 follow-ups then is marked unreachable', async () => {
    await tick(db, h, { llm });
    for (let i = 0; i < 4; i++) {
      await ff(49);
      await tick(db, h, { llm });
    }
    expect(await stateOf('p-marsh')).toBe('unreachable');
  });

  it('happy path: approve booking → office confirms → booked', async () => {
    const { requestBooking } = await import('@/engine/booking');
    await tick(db, h, { llm });
    await ff(7);
    await tick(db, h, { llm });
    const [cand] = await db
      .select({ id: candidates.id })
      .from(candidates)
      .innerJoin(providers, eq(providers.id, candidates.providerId))
      .where(and(eq(candidates.householdId, h), eq(providers.externalId, 'p-okafor')));
    const d = await requestBooking(db, h, cand.id);
    expect(d.tier).toBe('explicit');
    const now = new Date(Date.now() + 7 * 3600_000);
    expect((await approveDraft(db, h, { draftId: d.id, version: d.version, bodyHash: d.bodyHash, via: 'button', now })).ok).toBe(true);
    await ff(1); // past the undo window
    await tick(db, h, { llm });
    await ff(4);
    await tick(db, h, { llm });
    expect(await stateOf('p-okafor')).toBe('booked');
    const [cs] = await db.select().from(careCases).where(eq(careCases.householdId, h));
    expect(cs.status).toBe('booked');
  });
});

describe('digest', () => {
  it('groups updates and asks at most one question', async () => {
    const { renderDigest } = await import('@/engine/tick');
    const text = renderDigest([
      { kind: 'fit', text: 'dr. a: mon jan 4, 9:30am, 1.8 mi' },
      { kind: 'out', text: 'dr. b (evaluations only, no ongoing care)' },
      { kind: 'alert', text: 'heads up: injection' },
      { kind: 'fit', text: 'dr. c: fri jan 1 — needs a referral from his pcp first' },
    ]);
    expect(text.indexOf('heads up')).toBe(0);
    expect(text).toMatch(/2 offices confirmed/);
    expect(text).toMatch(/ruled out: dr\. b/i);
    expect(text.match(/\?/g)?.length).toBe(1);
  });

  it('once Leo is booked, new matches are backups and florence does not push another booking', async () => {
    const { renderDigest } = await import('@/engine/tick');
    const text = renderDigest([{ kind: 'alert', text: 'Booked: Dr. A confirmed.' }, { kind: 'fit', text: 'Dr. C: Thu Dec 24' }], true);
    expect(text).toMatch(/backup/i);
    expect(text).not.toMatch(/would you like me to book/i);
  });

  it('referral requirement is surfaced with the slot', async () => {
    await tick(db, h, { llm });
    await ff(7);
    await tick(db, h, { llm });
    const msgs = await db.select().from(messages).where(and(eq(messages.householdId, h), eq(messages.author, 'florence')));
    expect(msgs.map((m) => m.body).join('\n')).toMatch(/nakamura[^\n]*referral/i);
  });
});

describe('contradictions', () => {
  it('an office that contradicts itself is never offered as bookable', async () => {
    await tick(db, h, { llm });
    await ff(30);
    await tick(db, h, { llm });
    expect(await stateOf('p-brennan')).not.toBe('slot_offered');
    const msgs = await db.select().from(messages).where(and(eq(messages.householdId, h), eq(messages.author, 'florence')));
    const last = msgs.at(-1)!;
    expect(last.body).not.toMatch(/^- Dr\. Siobhan Brennan:/m); // never listed as a confirmed option
  });
});

describe('booking after a change of mind', () => {
  it('after undo or reject, the same office can be booked again; never two live requests', async () => {
    const { requestBooking, BookingError } = await import('@/engine/booking');
    const { cancelDraft, rejectDraft } = await import('@/domain/drafts');
    await tick(db, h, { llm });
    await ff(7);
    await tick(db, h, { llm });
    const [cand] = await db
      .select({ id: candidates.id })
      .from(candidates)
      .innerJoin(providers, eq(providers.id, candidates.providerId))
      .where(and(eq(candidates.householdId, h), eq(providers.externalId, 'p-okafor')));
    const d1 = await requestBooking(db, h, cand.id);
    await expect(requestBooking(db, h, cand.id)).rejects.toBeInstanceOf(BookingError); // pending: no duplicate
    const now = new Date(Date.now() + 7 * 3600_000);
    expect((await approveDraft(db, h, { draftId: d1.id, version: d1.version, bodyHash: d1.bodyHash, via: 'button', now })).ok).toBe(true);
    await expect(requestBooking(db, h, cand.id)).rejects.toBeInstanceOf(BookingError); // sending: no duplicate
    expect((await cancelDraft(db, h, d1.id, now)).ok).toBe(true); // undo
    const d2 = await requestBooking(db, h, cand.id);
    expect((await rejectDraft(db, h, d2.id, now)).ok).toBe(true);
    const d3 = await requestBooking(db, h, cand.id);
    expect(d3.kind).toBe('book');
  });
});
