import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@/db/client';
import { careCases, consentGrants, drafts, eventLog, ledgerEntries, messages, providers } from '@/db/schema';
import { seedHousehold } from '@/db/seed';
import { makeTestDb } from './helpers/testDb';

let db: Db;
let h: string;
beforeEach(async () => {
  db = await makeTestDb();
  h = await seedHousehold(db, { sessionTokenHash: 'test' });
});

describe('schema + seed', () => {
  it('seed creates one open case, ≥8 providers, standing grant', async () => {
    expect(await db.select().from(careCases).where(eq(careCases.householdId, h))).toHaveLength(1);
    expect((await db.select().from(providers).where(eq(providers.householdId, h))).length).toBeGreaterThanOrEqual(8);
    const grants = await db.select().from(consentGrants).where(eq(consentGrants.householdId, h));
    expect(grants.map((g) => g.scope)).toContain('standing_inquiries');
  });

  it('ledger_entry and event_log are append-only', async () => {
    await db.insert(ledgerEntries).values({ householdId: h, draftId: crypto.randomUUID(), recipientLabel: 'x', body: 'b', disclosed: [], basis: 'standing' });
    await expect(db.update(ledgerEntries).set({ body: 'changed' })).rejects.toThrow();
    await expect(db.delete(ledgerEntries)).rejects.toThrow();
    await db.insert(eventLog).values({ householdId: h, type: 't' });
    await expect(db.delete(eventLog)).rejects.toThrow();
  });

  it('message (household_id, client_msg_id) is unique', async () => {
    const m = { householdId: h, thread: 'parent', direction: 'in', author: 'dana', body: 'hi', clientMsgId: 'abc' };
    await db.insert(messages).values(m);
    await expect(db.insert(messages).values(m)).rejects.toThrow();
  });

  it('draft status/kind CHECK constraints reject garbage', async () => {
    const [c] = await db.select().from(careCases).where(eq(careCases.householdId, h));
    await expect(
      db.insert(drafts).values({ householdId: h, caseId: c.id, kind: 'yolo', recipientLabel: 'x', body: 'b', bodyHash: 'h', tier: 'standing' }),
    ).rejects.toThrow();
  });

  it('two seeded households are isolated', async () => {
    const h2 = await seedHousehold(db, { sessionTokenHash: 'test2' });
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(providers).where(eq(providers.householdId, h2));
    expect(n).toBeGreaterThan(0);
    expect(h2).not.toBe(h);
  });
});
