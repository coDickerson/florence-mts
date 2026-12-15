import { and, desc, eq, isNull, lt, or, sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { households, messages } from '@/db/schema';
import { runParentTurn, tryFastPath } from '@/agent/conversation';
import type { LLM, TurnRequest } from '@/agent/llm';
import { tick } from '@/engine/tick';
import { hit } from './limits';

const LEASE_MS = 90_000;
const QUIET_MS = 2_500; // a gap this long after Dana's last text (and no typing) means she's done
const MAX_WAIT_MS = 15_000; // never leave her hanging longer than this
const MAX_TURNS = 4;
const RETRY_AFTER_FAIL_MS = 20_000;
export const FALLBACK = "Got your message. I'm having trouble on my end right now, and I'll answer as soon as I can.";
const OUT_OF_BUDGET = "I've hit my usage limit for the moment, so I'll pick this back up shortly. Nothing was sent.";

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

/** "florence is typing" — but not while she's politely waiting for Dana to finish typing. */
export async function isBusy(db: Db, h: string): Promise<boolean> {
  const [x] = await db.select({ l: households.turnLeaseUntil, t: households.typingUntil }).from(households).where(eq(households.id, h));
  const now = new Date();
  return !!x?.l && x.l > now && !(x.t && x.t > now);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * People text in bursts ("what are we waiting for" … "and what are my options").
 * Wait until Dana has stopped typing and there's been a short gap since her last text, so one reply
 * covers the whole thought. Bounded, so a stuck typing signal can't stall her.
 */
export async function waitForQuiet(db: Db, h: string, quietMs = QUIET_MS, maxMs = MAX_WAIT_MS) {
  const until = Date.now() + maxMs;
  while (Date.now() < until) {
    const [x] = await db.select({ t: households.typingUntil }).from(households).where(eq(households.id, h));
    const [last] = await db
      .select({ at: messages.createdAt })
      .from(messages)
      .where(and(eq(messages.householdId, h), eq(messages.author, 'dana'), isNull(messages.processedAt)))
      .orderBy(desc(messages.seq))
      .limit(1);
    if (!last) return;
    const typing = !!x?.t && x.t.getTime() > Date.now();
    if (!typing && Date.now() - last.at.getTime() >= quietMs) return;
    await sleep(300);
  }
}

const renew = (db: Db, h: string) =>
  db.update(households).set({ turnLeaseUntil: new Date(Date.now() + LEASE_MS) }).where(eq(households.id, h));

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
    await tick(db, h, { llm }).catch(async () => {
      // reader outage etc.: engine steps are idempotent, next sync retries
    });
    for (let i = 0; i < MAX_TURNS && (await hasUnprocessed(db, h)); i++) {
      if (opts.debounce !== false) await waitForQuiet(db, h);
      await renew(db, h);
      const [hh] = await db.select({ f: households.lastTurnFailedAt }).from(households).where(eq(households.id, h));
      if (hh?.f && Date.now() - hh.f.getTime() < RETRY_AFTER_FAIL_MS) {
        await tryFastPath(db, h); // backing off the model, but a plain yes/undo needs no model
        break;
      }
      try {
        await runParentTurn(db, h, llm); // if more texts arrived mid-turn, it bows out and we go again with all of them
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
