import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@/db/client';
import { candidates, careCases, criterionChecks, eventLog, providers } from '@/db/schema';
import { seedHousehold } from '@/db/seed';
import { getFacts, getRecord, upsertFact } from '@/domain/memory';
import { makeTestDb } from './helpers/testDb';

let db: Db;
let h: string;
beforeEach(async () => {
  db = await makeTestDb();
  h = await seedHousehold(db, { sessionTokenHash: 't' });
});
afterEach(() => vi.useRealTimers());

describe('getRecord', () => {
  it('builds from seed', async () => {
    const r = await getRecord(db, h);
    expect(r.guardian.name).toBe('Dana Reyes');
    expect(r.diagnoses).toEqual(['epilepsy', 'autism']);
    expect(r.plan.memberId).toBe('GBH-4417-0923');
    expect([r.city, r.address, r.zip]).toEqual(['Oakland', '418 Grand Ave', '94610']);
    expect(r.grants).toEqual(['standing_inquiries']);
  });

  it('age is 7 for dob 2019-03-14 as of 2026-12-14', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-14T12:00:00Z'));
    expect((await getRecord(db, h)).child.ageYears).toBe(7);
    vi.setSystemTime(new Date('2027-03-13T12:00:00Z'));
    expect((await getRecord(db, h)).child.ageYears).toBe(7);
    vi.setSystemTime(new Date('2027-03-14T12:00:00Z'));
    expect((await getRecord(db, h)).child.ageYears).toBe(8);
  });
});

describe('upsertFact', () => {
  const newPlan = (name: string) => ({
    subject: 'child',
    key: 'plan',
    value: { name, memberId: 'X1' },
    sourceType: 'parent_message' as const,
    sourceRef: 'msg:1',
  });

  it('supersedes previous and getRecord reflects latest', async () => {
    const r = await upsertFact(db, h, { subject: 'child', key: 'meds', value: ['a'], sourceType: 'parent_message', sourceRef: 'm' });
    expect(r.supersededId).toBeDefined();
    expect((await getRecord(db, h)).meds).toEqual(['a']);
    const facts = await getFacts(db, h);
    expect(facts.filter((f) => f.key === 'meds')).toHaveLength(1);
    expect(facts.find((f) => f.key === 'meds')?.sourceType).toBe('parent_message');
    expect(await db.select().from(eventLog).where(eq(eventLog.type, 'memory_superseded'))).toHaveLength(1);
  });

  it('insurance change resets plan checks', async () => {
    const [c] = await db.select().from(careCases).where(eq(careCases.householdId, h));
    const [p] = await db.select().from(providers).where(eq(providers.householdId, h));
    const [cand] = await db.insert(candidates).values({ householdId: h, caseId: c.id, providerId: p.id }).returning();
    await db.insert(criterionChecks).values([
      { householdId: h, candidateId: cand.id, checkId: 'base.takes_plan', status: 'confirmed', value: true, evidenceQuote: 'we take it', checkedAt: new Date() },
      { householdId: h, candidateId: cand.id, checkId: 'base.sees_age', status: 'confirmed', value: true },
    ]);
    const r = await upsertFact(db, h, newPlan('Other Plan'));
    expect(r.invalidatedChecks).toBe(1);
    const rows = await db.select().from(criterionChecks);
    const plan = rows.find((x) => x.checkId === 'base.takes_plan')!;
    expect(plan).toMatchObject({ status: 'unknown', value: null, evidenceQuote: null, checkedAt: null });
    expect(rows.find((x) => x.checkId === 'base.sees_age')!.status).toBe('confirmed');
  });

  it('same plan name does not reset checks', async () => {
    const r = await upsertFact(db, h, newPlan('Golden Bay Health Plan (Medi-Cal)'));
    expect(r.invalidatedChecks).toBe(0);
  });
});
