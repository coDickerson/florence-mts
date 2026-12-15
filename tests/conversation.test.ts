import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@/db/client';
import { candidates, careCases, drafts, eventLog, households, messages, outbox, providers } from '@/db/schema';
import { seedHousehold } from '@/db/seed';
import { SimulatedOffice } from '@/adapters/office/simulated';
import { fixtureText, fixtureToolCall, FixtureLLM } from '@/agent/llm';
import { runParentTurn } from '@/agent/conversation';
import { executeTool, type ToolContext } from '@/agent/tools';
import { dispatchDue } from '@/domain/drafts';
import { tick } from '@/engine/tick';
import { budgeted, BudgetExceeded, processHousehold } from '@/server/turns';
import { LIMITS } from '@/server/limits';
import { makeTestDb } from './helpers/testDb';
import { RuleReaderLLM } from './helpers/ruleReader';

let db: Db;
let h: string;

const say = async (body: string, at = new Date()) => {
  const [m] = await db
    .insert(messages)
    .values({ householdId: h, thread: 'parent', direction: 'in', author: 'dana', body, clientMsgId: crypto.randomUUID(), createdAt: at })
    .returning();
  return m;
};
const ctxFor = (text: string, sentAt = new Date()): ToolContext => ({ db, householdId: h, parentText: text, parentMessageId: crypto.randomUUID(), parentSentAt: sentAt });
const pending = () => db.select().from(drafts).where(and(eq(drafts.householdId, h), eq(drafts.status, 'pending')));

/** Engine run to the point where Osei's office asked for DOB (one explicit draft waiting). */
async function withOnePendingDraft() {
  const llm = new RuleReaderLLM();
  await tick(db, h, { llm });
  const [x] = await db.select().from(households).where(eq(households.id, h));
  await db.update(households).set({ simClockOffsetMs: Number(x.simClockOffsetMs) + 3 * 3600_000 }).where(eq(households.id, h));
  await tick(db, h, { llm });
  const p = await pending();
  expect(p.length).toBe(1);
  return p[0];
}

beforeEach(async () => {
  db = await makeTestDb();
  h = await seedHousehold(db, { sessionTokenHash: 't' });
});

describe('text approvals', () => {
  it('clear yes approves the one waiting draft', async () => {
    const d = await withOnePendingDraft();
    const r = await executeTool(ctxFor('yes send it'), 'approve_pending_draft', { draftId: d.id, quote: 'yes send it' });
    expect(r.ok).toBe(true);
    expect((await db.select().from(outbox).where(eq(outbox.draftId, d.id))).length).toBe(1);
  });

  for (const text of ['i guess?', 'yes but change the phone number', 'not ok', 'no', 'wait', 'book it later maybe', 'ok don\u2019t send', 'yes?', 'yes, after i check with my husband']) {
    it(`"${text}" is not an approval`, async () => {
      const d = await withOnePendingDraft();
      const quote = text.split(' ')[0];
      const r = await executeTool(ctxFor(text), 'approve_pending_draft', { draftId: d.id, quote });
      expect(r.ok).toBe(false);
      expect((await pending()).length).toBe(1);
    });
  }

  for (const text of ['Yes!', 'ok send it', 'yep, go ahead', 'Y', 'okay thanks']) {
    it(`"${text}" approves`, async () => {
      const d = await withOnePendingDraft();
      const r = await executeTool(ctxFor(text), 'approve_pending_draft', { draftId: d.id, quote: text.split(/[ ,!]/)[0] });
      expect(r.ok).toBe(true);
    });
  }

  it('model cannot invent a quote Dana did not write', async () => {
    const d = await withOnePendingDraft();
    const r = await executeTool(ctxFor('book'), 'approve_pending_draft', { draftId: d.id, quote: 'ok' });
    expect(r.ok).toBe(false);
  });

  it("a yes sent before the draft existed doesn't approve it", async () => {
    const d = await withOnePendingDraft();
    const r = await executeTool(ctxFor('yes', new Date(Date.now() - 60_000)), 'approve_pending_draft', { draftId: d.id, quote: 'yes' });
    expect(r.ok).toBe(false);
    expect(r.content).toMatch(/after dana's message|shown/);
  });

  it('ambiguous yes with two drafts waiting asks which', async () => {
    const d = await withOnePendingDraft();
    const cs = await db.select().from(careCases).where(eq(careCases.householdId, h));
    await executeTool(ctxFor('send them a question'), 'message_office', { candidateId: d.candidateId, body: 'do you have parking?' });
    expect((await pending()).length).toBe(2);
    expect(cs.length).toBe(1);
    const r = await executeTool(ctxFor('yes'), 'approve_pending_draft', { draftId: d.id, quote: 'yes' });
    expect(r.ok).toBe(false);
    expect(r.content).toMatch(/ambiguous/);
  });

  it('with two waiting, naming one office approves only that one; naming the wrong one does nothing', async () => {
    const d = await withOnePendingDraft(); // to Osei
    const [ok] = await db
      .select({ id: candidates.id })
      .from(candidates)
      .innerJoin(providers, eq(providers.id, candidates.providerId))
      .where(and(eq(candidates.householdId, h), eq(providers.externalId, 'p-okafor')));
    await executeTool(ctxFor('ask okafor about parking'), 'message_office', { candidateId: ok.id, body: 'do you have parking?' });
    const two = await pending();
    expect(two.length).toBe(2);
    const okDraft = two.find((x) => x.id !== d.id)!;
    const wrong = await executeTool(ctxFor('yes okafor'), 'approve_pending_draft', { draftId: d.id, quote: 'yes' });
    expect(wrong.ok).toBe(false);
    const r = await executeTool(ctxFor('yes, send the Okafor booking'), 'approve_pending_draft', { draftId: okDraft.id, quote: 'send' });
    expect(r.ok).toBe(true);
    expect((await pending()).map((x) => x.id)).toEqual([d.id]);
    const notYes = await executeTool(ctxFor('osei maybe later'), 'approve_pending_draft', { draftId: d.id, quote: 'osei' });
    expect(notYes.ok).toBe(false);
    for (const t of ['send a message to osei', 'send a booking request to osei', 'yes send osei a note', 'ask osei about parking', 'osei?', 'yes osei and tell them about his meds']) {
      const r2 = await executeTool(ctxFor(t), 'approve_pending_draft', { draftId: d.id, quote: t.split(' ')[0].replace('?', '') });
      expect(r2.ok, t).toBe(false);
    }
  });

  for (const t of ['yes send the okafor one', 'send the okafor one', 'yes okafor', 'okafor yes please', 'ok send okafor']) {
    it(`"${t}" approves only the Okafor message when two are waiting`, async () => {
      const d = await withOnePendingDraft();
      const [ok] = await db
        .select({ id: candidates.id })
        .from(candidates)
        .innerJoin(providers, eq(providers.id, candidates.providerId))
        .where(and(eq(candidates.householdId, h), eq(providers.externalId, 'p-okafor')));
      await executeTool(ctxFor('ask okafor about parking'), 'message_office', { candidateId: ok.id, body: 'do you have parking?' });
      const okDraft = (await pending()).find((x) => x.id !== d.id)!;
      const r = await executeTool(ctxFor(t, new Date(Date.now() + 1000)), 'approve_pending_draft', { draftId: okDraft.id, quote: t.split(' ')[0] });
      expect(r.ok).toBe(true);
      expect((await pending()).map((x) => x.id)).toEqual([d.id]);
    });
  }

  it("a yes can't approve a message whose approval text she was never sent", async () => {
    const d = await withOnePendingDraft();
    const { createDraft } = await import('@/domain/drafts');
    await executeTool(ctxFor('x'), 'reject_draft', { draftId: d.id, quote: 'x' }).catch(() => undefined);
    await db.update(drafts).set({ status: 'rejected' }).where(eq(drafts.id, d.id));
    const unseen = await createDraft(db, h, {
      caseId: d.caseId,
      candidateId: d.candidateId,
      kind: 'share_info',
      recipientProviderId: d.recipientProviderId,
      recipientLabel: d.recipientLabel,
      body: "Leo's date of birth is 2019-03-14.",
      declared: ['dob'],
      authoredBy: 'template',
      now: new Date(),
      announce: false,
    });
    const r = await executeTool(ctxFor('yes', new Date(Date.now() + 1000)), 'approve_pending_draft', { draftId: unseen.id, quote: 'yes' });
    expect(r.ok).toBe(false);
    expect(r.content).toMatch(/shown/);
  });

  it('anything needing approval is texted to Dana with the exact message and what it shares', async () => {
    const d = await withOnePendingDraft();
    const asks = (await db.select().from(messages).where(eq(messages.householdId, h))).filter(
      (m) => (m.meta as { kind?: string } | null)?.kind === 'approval_ask',
    );
    expect(asks.length).toBe(1);
    expect(asks[0].body).toContain(d.body);
    expect(asks[0].body).toMatch(/It shares his date of birth/);
    expect(asks[0].body).toMatch(/Reply "yes"/);
    const digest = (await db.select().from(messages).where(eq(messages.householdId, h))).filter(
      (m) => (m.meta as { kind?: string } | null)?.kind === 'digest',
    );
    expect(asks[0].seq).toBeGreaterThan(digest.at(-1)!.seq); // the ask comes after the update that mentions it
  });
});

describe('model-written messages', () => {
  it('always need explicit approval, even harmless text', async () => {
    const d = await withOnePendingDraft();
    const r = await executeTool(ctxFor('ask about parking'), 'message_office', { candidateId: d.candidateId, body: 'do you have parking?' });
    expect(r.ok).toBe(true);
    const ds = await pending();
    expect(ds.every((x) => x.tier === 'explicit')).toBe(true);
    expect((await db.select().from(outbox).where(eq(outbox.draftId, JSON.parse(r.content).draftId))).length).toBe(0);
  });

  it('cannot message anyone outside the search', async () => {
    await withOnePendingDraft();
    const r = await executeTool(ctxFor('text my ex'), 'message_office', { candidateId: crypto.randomUUID(), body: 'hi' });
    expect(r.ok).toBe(false);
  });

  it('unknown tools and malformed input are refused', async () => {
    expect((await executeTool(ctxFor('x'), 'send_sms', { to: '555' })).ok).toBe(false);
    expect((await executeTool(ctxFor('x'), 'pause_search', { paused: 'yes' })).ok).toBe(false);
  });
});

describe('turn runner', () => {
  it('double texts become one turn and one reply', async () => {
    await say('hey');
    await say('wheres we at');
    const llm = new FixtureLLM();
    llm.turns.push(fixtureText("here's where we are."));
    await runParentTurn(db, h, llm);
    const out = await db.select().from(messages).where(and(eq(messages.householdId, h), eq(messages.author, 'florence')));
    expect(out.at(-1)!.body).toBe("here's where we are.");
    expect(llm.calls.filter((c) => c.kind === 'turn').length).toBe(1);
    const unprocessed = await db.select().from(messages).where(and(eq(messages.householdId, h), eq(messages.author, 'dana')));
    expect(unprocessed.every((m) => m.processedAt)).toBe(true);
  });

  it('distress: pause tool stops outreach', async () => {
    await say("i cant do this anymore, too much");
    const llm = new FixtureLLM();
    llm.turns.push(fixtureToolCall('pause_search', { paused: true }), fixtureText("that's a lot. i paused everything."));
    await runParentTurn(db, h, llm);
    const [cs] = await db.select().from(careCases).where(eq(careCases.householdId, h));
    expect(cs.status).toBe('paused');
  });

  it('a failed turn that already acted is closed out, not re-run', async () => {
    await say('pause it');
    const llm = new FixtureLLM();
    llm.turns.push(fixtureToolCall('pause_search', { paused: true }));
    llm.turn = (async (req) => {
      if (llm.calls.length >= 1) throw new Error('overloaded');
      return FixtureLLM.prototype.turn.call(llm, req);
    }) as FixtureLLM['turn'];
    await runParentTurn(db, h, llm);
    const dana = await db.select().from(messages).where(and(eq(messages.householdId, h), eq(messages.author, 'dana')));
    expect(dana.every((m) => m.processedAt)).toBe(true);
  });

  it('a failed turn with no actions leaves the message for retry', async () => {
    await say('hello?');
    const llm = new FixtureLLM();
    llm.turn = async () => {
      throw new Error('overloaded');
    };
    await expect(runParentTurn(db, h, llm)).rejects.toThrow();
    const dana = await db.select().from(messages).where(and(eq(messages.householdId, h), eq(messages.author, 'dana')));
    expect(dana.some((m) => !m.processedAt)).toBe(true);
  });

  it('every model call counts against the budget', async () => {
    const llm = budgeted(db, h, new FixtureLLM());
    for (let i = 0; i < LIMITS.llm_call.max; i++) await llm.turn({} as never);
    await expect(llm.turn({} as never)).rejects.toBeInstanceOf(BudgetExceeded);
  });

  it('refusals are logged', async () => {
    await executeTool(ctxFor('x'), 'approve_pending_draft', { draftId: crypto.randomUUID(), quote: 'nope' });
    const ev = await db.select().from(eventLog).where(and(eq(eventLog.householdId, h), eq(eventLog.type, 'tool_refused')));
    expect(ev.length).toBe(1);
  });
});

/** A model that is down: every call throws, and is counted. */
const modelDown = () => {
  const llm = new FixtureLLM();
  const fail = async () => {
    llm.calls.push({ kind: 'turn', req: null });
    throw new Error('model down');
  };
  llm.turn = fail;
  llm.structured = fail as FixtureLLM['structured'];
  return llm;
};
const lastFlorence = async () =>
  (await db.select().from(messages).where(and(eq(messages.householdId, h), eq(messages.author, 'florence')))).sort((a, b) => a.seq - b.seq).at(-1)!;
const draftById = async (id: string) => (await db.select().from(drafts).where(eq(drafts.id, id)))[0];
const okaforCandidate = async () =>
  (
    await db
      .select({ id: candidates.id })
      .from(candidates)
      .innerJoin(providers, eq(providers.id, candidates.providerId))
      .where(and(eq(candidates.householdId, h), eq(providers.externalId, 'p-okafor')))
  )[0];

describe('approve and undo without the model', () => {
  it('a plain yes approves the waiting draft with the model down, and florence confirms', async () => {
    const d = await withOnePendingDraft();
    await say('yes');
    const llm = modelDown();
    expect((await runParentTurn(db, h, llm)).replied).toBe(true);
    expect(llm.calls.length).toBe(0);
    expect((await draftById(d.id)).status).toBe('approved');
    expect((await db.select().from(outbox).where(eq(outbox.draftId, d.id))).length).toBe(1);
    expect((await lastFlorence()).body).toBe('Approved. The message to Dr. Kwame Osei goes out in 30 seconds. Reply "undo" to stop it.');
    const dana = await db.select().from(messages).where(and(eq(messages.householdId, h), eq(messages.author, 'dana')));
    expect(dana.every((m) => m.processedAt)).toBe(true);
    const ev = await db.select().from(eventLog).where(and(eq(eventLog.householdId, h), eq(eventLog.type, 'fast_path')));
    expect(ev.map((e) => e.data)).toEqual([{ action: 'approve', draftId: d.id }]);
  });

  it('"undo" stops an approved message with the model down, and nothing is ever sent', async () => {
    const d = await withOnePendingDraft();
    await say('yes');
    const llm = modelDown();
    await runParentTurn(db, h, llm);
    await say('undo please');
    await runParentTurn(db, h, llm);
    expect(llm.calls.length).toBe(0);
    expect((await draftById(d.id)).status).toBe('cancelled');
    expect((await lastFlorence()).body).toBe('Stopped. Nothing was sent to Dr. Kwame Osei.');
    expect(await dispatchDue(db, h, new Date(Date.now() + 365 * 86400_000), (tx) => new SimulatedOffice(tx))).toBe(0);
  });

  it('"undo" works even while florence is backing off after a failed model call', async () => {
    const d = await withOnePendingDraft();
    await executeTool(ctxFor('yes'), 'approve_pending_draft', { draftId: d.id, quote: 'yes' });
    await db.update(households).set({ lastTurnFailedAt: new Date() }).where(eq(households.id, h));
    await say("don't send");
    await processHousehold(db, h, modelDown(), { debounce: false });
    expect((await draftById(d.id)).status).toBe('cancelled');
  });

  it('"undo" with two approved messages in their undo window does not guess', async () => {
    const d = await withOnePendingDraft();
    await executeTool(ctxFor('ask okafor about parking'), 'message_office', { candidateId: (await okaforCandidate()).id, body: 'do you have parking?' });
    const okDraft = (await pending()).find((x) => x.id !== d.id)!;
    expect((await executeTool(ctxFor('yes okafor'), 'approve_pending_draft', { draftId: okDraft.id, quote: 'yes' })).ok).toBe(true);
    expect((await executeTool(ctxFor('yes osei'), 'approve_pending_draft', { draftId: d.id, quote: 'yes' })).ok).toBe(true);
    await say('undo');
    const llm = new FixtureLLM();
    llm.turns.push(fixtureText('Which one should I stop, Dr. Okafor or Dr. Osei?'));
    await runParentTurn(db, h, llm);
    expect(llm.calls.length).toBe(1);
    expect((await draftById(d.id)).status).toBe('approved');
    expect((await draftById(okDraft.id)).status).toBe('approved');
  });

  for (const text of ['yes?', 'yes but change the phone number']) {
    it(`"${text}" never takes the fast path`, async () => {
      const d = await withOnePendingDraft();
      await say(text);
      const llm = new FixtureLLM();
      llm.turns.push(fixtureText('What would you like me to change?'));
      await runParentTurn(db, h, llm);
      expect(llm.calls.length).toBe(1);
      expect((await draftById(d.id)).status).toBe('pending');
    });
  }
});

describe('a yes to a different question', () => {
  const florenceSays = (body: string) => db.insert(messages).values({ householdId: h, thread: 'parent', direction: 'out', author: 'florence', body });
  const later = () => new Date(Date.now() + 1000);

  it('a plain yes after florence asked something else does not approve the waiting draft', async () => {
    const d = await withOnePendingDraft(); // to Dr. Kwame Osei
    await florenceSays('Want me to widen the search?');
    const r = await executeTool(ctxFor('yes', later()), 'approve_pending_draft', { draftId: d.id, quote: 'yes' });
    expect(r.ok).toBe(false);
    expect(r.content).toMatch(/ask dana which/);
    expect((await pending()).length).toBe(1);
  });

  it('naming the recipient still approves it', async () => {
    const d = await withOnePendingDraft();
    await florenceSays('Want me to widen the search?');
    const r = await executeTool(ctxFor('yes osei', later()), 'approve_pending_draft', { draftId: d.id, quote: 'yes' });
    expect(r.ok).toBe(true);
  });

  it("a plain yes counts when florence's last message was about that draft's recipient", async () => {
    const d = await withOnePendingDraft();
    await florenceSays("I drafted a reply to Dr. Osei's office with Leo's date of birth. Reply yes to send it.");
    const r = await executeTool(ctxFor('yes', later()), 'approve_pending_draft', { draftId: d.id, quote: 'yes' });
    expect(r.ok).toBe(true);
  });

  it('the no-model fast path follows the same rule', async () => {
    const d = await withOnePendingDraft();
    await florenceSays('Want me to widen the search?');
    await say('yes', later());
    const llm = new FixtureLLM();
    llm.turns.push(fixtureText('Do you mean widen the search, or send the message to Dr. Osei?'));
    await runParentTurn(db, h, llm);
    expect(llm.calls.length).toBe(1);
    expect((await draftById(d.id)).status).toBe('pending');
  });
});
