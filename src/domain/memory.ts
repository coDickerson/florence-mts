import { and, desc, eq, isNull } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { children, consentGrants, criterionChecks, eventLog, guardians, memoryFacts } from '@/db/schema';
import type { HouseholdRecord } from './types';

type Fact = typeof memoryFacts.$inferSelect;

async function latestFacts(db: Db, householdId: string): Promise<Fact[]> {
  const rows = await db
    .select()
    .from(memoryFacts)
    .where(and(eq(memoryFacts.householdId, householdId), isNull(memoryFacts.supersededBy)))
    .orderBy(desc(memoryFacts.createdAt));
  const seen = new Set<string>();
  return rows.filter((r) => (seen.has(r.key) ? false : (seen.add(r.key), true)));
}

function ageYears(dob: string, now: Date): number {
  const [y, m, d] = dob.split('-').map(Number);
  let age = now.getUTCFullYear() - y;
  const md = now.getUTCMonth() + 1 - m || now.getUTCDate() - d;
  if (md < 0) age--;
  return age;
}

export async function getRecord(db: Db, householdId: string): Promise<HouseholdRecord> {
  const [g] = await db.select().from(guardians).where(eq(guardians.householdId, householdId));
  const [c] = await db.select().from(children).where(eq(children.householdId, householdId));
  if (!g || !c) throw new Error(`household ${householdId} has no guardian/child`);
  const facts = new Map((await latestFacts(db, householdId)).map((f) => [f.key, f.value as unknown]));
  const grants = await db
    .select()
    .from(consentGrants)
    .where(and(eq(consentGrants.householdId, householdId), isNull(consentGrants.revokedAt)));
  const addr = (facts.get('address') ?? {}) as { city?: string; street?: string; zip?: string };
  const plan = (facts.get('plan') ?? {}) as { name?: string; memberId?: string };
  return {
    householdId,
    guardian: { id: g.id, name: g.name, phone: g.phone, email: g.email },
    child: { id: c.id, name: c.name, dob: c.dob, ageYears: ageYears(c.dob, new Date()) },
    diagnoses: (facts.get('diagnosis') as string[] | undefined) ?? [],
    meds: (facts.get('meds') as string[] | undefined) ?? [],
    plan: { name: plan.name ?? '', memberId: plan.memberId ?? '' },
    city: addr.city ?? '',
    address: addr.street ?? '',
    zip: addr.zip ?? '',
    grants: grants.map((x) => x.scope),
  };
}

export async function getFacts(db: Db, householdId: string) {
  return (await latestFacts(db, householdId)).map((f) => ({
    subject: f.subject,
    key: f.key,
    value: f.value,
    sourceType: f.sourceType,
    sourceRef: f.sourceRef,
    createdAt: f.createdAt,
  }));
}

export async function upsertFact(
  db: Db,
  householdId: string,
  f: {
    subject: string;
    key: string;
    value: unknown;
    sourceType: 'parent_message' | 'office_message' | 'document' | 'seed';
    sourceRef: string;
  },
): Promise<{ id: string; supersededId?: string; invalidatedChecks: number }> {
  return db.transaction(async (tx) => {
    const [prev] = await tx
      .select()
      .from(memoryFacts)
      .where(and(eq(memoryFacts.householdId, householdId), eq(memoryFacts.key, f.key), isNull(memoryFacts.supersededBy)))
      .orderBy(desc(memoryFacts.createdAt))
      .limit(1);
    const [row] = await tx
      .insert(memoryFacts)
      .values({ householdId, subject: f.subject, key: f.key, value: f.value, sourceType: f.sourceType, sourceRef: f.sourceRef })
      .returning({ id: memoryFacts.id });
    let invalidatedChecks = 0;
    if (prev) {
      await tx.update(memoryFacts).set({ supersededBy: row.id }).where(eq(memoryFacts.id, prev.id));
      const oldName = (prev.value as { name?: string } | null)?.name;
      const newName = (f.value as { name?: string } | null)?.name;
      if (f.key === 'plan' && oldName !== newName) {
        const reset = await tx
          .update(criterionChecks)
          .set({ status: 'unknown', value: null, evidenceMessageId: null, evidenceQuote: null, checkedAt: null })
          .where(and(eq(criterionChecks.householdId, householdId), eq(criterionChecks.checkId, 'base.takes_plan')))
          .returning({ id: criterionChecks.id });
        invalidatedChecks = reset.length;
      }
      await tx.insert(eventLog).values({
        householdId,
        type: 'memory_superseded',
        data: { key: f.key, supersededId: prev.id, newId: row.id, invalidatedChecks },
      });
    }
    return { id: row.id, supersededId: prev?.id, invalidatedChecks };
  });
}
