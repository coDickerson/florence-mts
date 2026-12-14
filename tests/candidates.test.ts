import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@/db/client';
import { candidates, careCases, eventLog, providers } from '@/db/schema';
import { seedHousehold } from '@/db/seed';
import { ALLOWED_TRANSITIONS, transitionCandidate } from '@/domain/candidates';
import { CANDIDATE_STATES, type CandidateState } from '@/domain/types';
import { makeTestDb } from './helpers/testDb';

let db: Db;
let h: string;
let cid: string;
beforeEach(async () => {
  db = await makeTestDb();
  h = await seedHousehold(db, { sessionTokenHash: 't' });
  const [c] = await db.select().from(careCases).where(eq(careCases.householdId, h));
  const [p] = await db.select().from(providers).where(eq(providers.householdId, h));
  const [cand] = await db.insert(candidates).values({ householdId: h, caseId: c.id, providerId: p.id }).returning();
  cid = cand.id;
});

const state = async () => (await db.select().from(candidates).where(eq(candidates.id, cid)))[0];
const setState = (s: CandidateState) => db.update(candidates).set({ state: s }).where(eq(candidates.id, cid));

describe('candidate state machine', () => {
  it('legal transition bumps version and logs', async () => {
    const r = await transitionCandidate(db, h, cid, 'inquiring', 1);
    expect(r).toEqual({ ok: true, version: 2 });
    expect((await state()).state).toBe('inquiring');
    const logs = await db.select().from(eventLog).where(and(eq(eventLog.householdId, h), eq(eventLog.type, 'candidate_transition')));
    expect(logs).toHaveLength(1);
  });

  it('booked→inquiring illegal, and logged', async () => {
    await setState('booked');
    expect(await transitionCandidate(db, h, cid, 'inquiring')).toEqual({ ok: false, reason: 'illegal' });
    expect((await state()).state).toBe('booked');
    const logs = await db.select().from(eventLog).where(eq(eventLog.type, 'candidate_transition_rejected'));
    expect(logs).toHaveLength(1);
  });

  it('booked cannot be dropped; every other state can', () => {
    expect(ALLOWED_TRANSITIONS.booked).toEqual([]);
    for (const s of CANDIDATE_STATES.filter((s) => s !== 'booked' && s !== 'dropped')) {
      expect(ALLOWED_TRANSITIONS[s]).toContain('dropped');
    }
  });

  it('stale version rejected', async () => {
    expect(await transitionCandidate(db, h, cid, 'inquiring', 5)).toEqual({ ok: false, reason: 'stale' });
    expect((await state()).state).toBe('discovered');
  });

  it('cross-household candidate → not_found', async () => {
    const other = await seedHousehold(db, { sessionTokenHash: 'other' });
    expect(await transitionCandidate(db, other, cid, 'inquiring')).toEqual({ ok: false, reason: 'not_found' });
  });
});
