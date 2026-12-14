import { and, desc, eq, isNull, lt, or, sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { households, messages } from '@/db/schema';
import { runParentTurn } from '@/agent/conversation';
import type { LLM, TurnRequest } from '@/agent/llm';
import { tick } from '@/engine/tick';
import { hit } from './limits';

const LEASE_MS = 90_000;
const DEBOUNCE_MS = 1_500;
const RETRY_AFTER_FAIL_MS = 20_000;
export const FALLBACK = "got your message. i'm having trouble thinking right now; i'll answer as soon as i can.";
const OUT_OF_BUDGET = "i've hit my limit for a bit, so i'll pick this back up shortly. nothing was sent.";

export class BudgetExceeded extends Error {}

/** Every model call (conversation steps and office-reply reads) counts against the household's hourly budget. */
export function budgeted(db: Db, h: string, llm: LLM): LLM {
  const gate = async () => {
    if (!(await hit(db, h, 'llm_call'))) throw new BudgetExceeded();
  };
  return {
    turn: async (req: TurnRequest) => (await gate(), llm.turn(req)),
    structured: async (req) => (await gate(), llm.structured(req)),
  };
}

async function acquire(db: Db, h: string): Promise<boolean> {
  const rows = await db
    .update(households)
    .set({ turnLeaseUntil: new Date(Date.now() + LEASE_MS) })
    .where(and(eq(households.id, h), or(isNull(households.turnLeaseUntil), lt(households.turnLeaseUntil, new Date()))))
    .returning({ id: households.id });
  return rows.length === 1;
}
const release = (db: Db, h: string) => db.update(households).set({ turnLeaseUntil: null }).where(eq(households.id, h));

export async function isBusy(db: Db, h: string): Promise<boolean> {
  const [x] = await db.select({ l: households.turnLeaseUntil }).from(households).where(eq(households.id, h));
  return !!x?.l && x.l > new Date();
}

const hasUnprocessed = async (db: Db, h: string) =>
  (
    await db
      .select({ n: sql<number>`count(*)::int` })
      .from(messages)
      .where(and(eq(messages.householdId, h), eq(messages.author, 'dana'), isNull(messages.processedAt)))
  )[0].n > 0;

async function postOnce(db: Db, h: string, body: string) {
  const [last] = await db
    .select({ body: messages.body })
    .from(messages)
    .where(and(eq(messages.householdId, h), eq(messages.thread, 'parent'), eq(messages.author, 'florence')))
    .orderBy(desc(messages.seq))
    .limit(1);
  if (last?.body !== body) await db.insert(messages).values({ householdId: h, thread: 'parent', direction: 'out', author: 'florence', body });
}

/**
 * The one place florence "runs" for a household: advance the case engine, then answer Dana.
 * Single-flight via a DB lease; debounced so double texts become one turn; loops while new
 * messages arrived during the turn, so she never gets a reply to a stale message.
 */
export async function processHousehold(db: Db, h: string, rawLlm: LLM, opts: { debounce?: boolean; waitMs?: number } = {}) {
  // Demo fast-forward waits for an in-flight run instead of silently skipping (the clock already moved).
  const until = Date.now() + (opts.waitMs ?? 0);
  while (!(await acquire(db, h))) {
    if (Date.now() >= until) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  const llm = budgeted(db, h, rawLlm);
  try {
    if (opts.debounce !== false) await new Promise((r) => setTimeout(r, DEBOUNCE_MS));
    await tick(db, h, { llm }).catch(async () => {
      // reader outage etc.: engine steps are idempotent, next sync retries
    });
    for (let i = 0; i < 3 && (await hasUnprocessed(db, h)); i++) {
      const [hh] = await db.select({ f: households.lastTurnFailedAt }).from(households).where(eq(households.id, h));
      if (hh?.f && Date.now() - hh.f.getTime() < RETRY_AFTER_FAIL_MS) break;
      try {
        await runParentTurn(db, h, llm);
        await db.update(households).set({ lastTurnFailedAt: null }).where(eq(households.id, h));
      } catch (e) {
        if (e instanceof BudgetExceeded) {
          await postOnce(db, h, OUT_OF_BUDGET);
          break;
        }
        console.error('turn failed', e instanceof Error ? e.message : e);
        await db.update(households).set({ lastTurnFailedAt: new Date() }).where(eq(households.id, h));
        await postOnce(db, h, FALLBACK);
        break;
      }
    }
  } finally {
    await release(db, h);
  }
}
