import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@/db/client';
import { candidates, careCases, criterionChecks, eventLog, messages, providers } from '@/db/schema';
import { seedHousehold } from '@/db/seed';
import { recordFinding, setClaimed, verifyQuote } from '@/domain/evidence';
import { makeTestDb } from './helpers/testDb';

let db: Db;
let h: string;
let cid: string;
let msgId: string;
let otherMsgId: string;
const BODY = "Yes, we ARE accepting   new patients.\nWe don’t take Medi-Cal — sorry.";

beforeEach(async () => {
  db = await makeTestDb();
  h = await seedHousehold(db, { sessionTokenHash: 't' });
  const [c] = await db.select().from(careCases).where(eq(careCases.householdId, h));
  const [p1, p2] = await db.select().from(providers).where(eq(providers.householdId, h));
  const [cand] = await db.insert(candidates).values({ householdId: h, caseId: c.id, providerId: p1.id }).returning();
  cid = cand.id;
  const mk = (providerId: string, body: string) =>
    db.insert(messages).values({ householdId: h, thread: 'office', providerId, direction: 'in', author: 'office', body }).returning();
  msgId = (await mk(p1.id, BODY))[0].id;
  otherMsgId = (await mk(p2.id, BODY))[0].id;
});

const check = async () => (await db.select().from(criterionChecks).where(eq(criterionChecks.candidateId, cid)))[0];
const find = (value: unknown, quote: string, messageId = msgId, checkId = 'base.accepting_new') =>
  recordFinding(db, h, { candidateId: cid, checkId, value, messageId, quote });

describe('verifyQuote', () => {
  it('ignores punctuation the reader added, but not changed words', () => {
    const body = "hi, yes we're taking new pts. we do take golden bay medi-cal.";
    expect(verifyQuote(body, "yes, we're taking new pts")).toBe(true);
    expect(verifyQuote(body, "we're taking new pts.")).toBe(true);
    expect(verifyQuote(body, "yes we're not taking new pts")).toBe(false);
    expect(verifyQuote(body, 'we do take golden bay medi cal')).toBe(true);
  });
  it('normalizes case, whitespace, curly quotes, dashes', () => {
    expect(verifyQuote(BODY, 'we are accepting new patients')).toBe(true);
    expect(verifyQuote(BODY, "we don't take medi-cal - sorry")).toBe(true);
  });
  it('rejects quotes under 8 chars and non-substrings', () => {
    expect(verifyQuote(BODY, 'we ARE')).toBe(false);
    expect(verifyQuote(BODY, 'we accept everyone always')).toBe(false);
  });
});

describe('recordFinding', () => {
  it('verified quote confirms', async () => {
    expect(await find(true, 'we are accepting new patients')).toEqual({ status: 'confirmed', accepted: true });
    const c = await check();
    expect(c.evidenceMessageId).toBe(msgId);
    expect(c.checkedAt).not.toBeNull();
  });

  it('false value refutes', async () => {
    expect((await find(false, "we don't take medi-cal")).status).toBe('refuted');
  });

  it('fabricated quote does not confirm', async () => {
    expect(await find(true, 'we have openings next week')).toEqual({ status: 'unknown', accepted: false });
    expect(await check()).toBeUndefined();
    expect(await db.select().from(eventLog).where(eq(eventLog.type, 'evidence_rejected'))).toHaveLength(1);
  });

  it('fabricated quote leaves claimed status', async () => {
    await setClaimed(db, h, cid, 'base.accepting_new', true);
    expect((await find(true, 'totally made up quote')).status).toBe('claimed');
  });

  it('quote under 8 chars rejected', async () => {
    expect((await find(true, 'we ARE')).accepted).toBe(false);
  });

  it("quote from a different provider's message rejected", async () => {
    expect((await find(true, 'we are accepting new patients', otherMsgId)).accepted).toBe(false);
  });

  it('contradiction marks conflicting, keeping both', async () => {
    await find(true, 'we are accepting new patients');
    const r = await find(false, "we don't take medi-cal");
    expect(r).toEqual({ status: 'conflicting', accepted: true });
    expect((await check()).value).toEqual({ previous: true, latest: false });
  });

  it('same value again stays confirmed', async () => {
    await find(true, 'we are accepting new patients');
    expect((await find(true, 'we are accepting new patients')).status).toBe('confirmed');
  });
});

describe('setClaimed', () => {
  it('sets claimed but never downgrades', async () => {
    await setClaimed(db, h, cid, 'base.accepting_new', true);
    expect((await check()).status).toBe('claimed');
    await find(true, 'we are accepting new patients');
    await setClaimed(db, h, cid, 'base.accepting_new', false);
    expect((await check()).status).toBe('confirmed');
  });
});
