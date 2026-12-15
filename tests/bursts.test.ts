import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@/db/client';
import { households, messages } from '@/db/schema';
import { seedHousehold } from '@/db/seed';
import { fixtureText, FixtureLLM } from '@/agent/llm';
import { runParentTurn } from '@/agent/conversation';
import { waitForQuiet } from '@/server/turns';
import { makeTestDb } from './helpers/testDb';

let db: Db;
let h: string;
const say = (body: string) =>
  db.insert(messages).values({ householdId: h, thread: 'parent', direction: 'in', author: 'dana', body, clientMsgId: crypto.randomUUID() });
const florence = () => db.select().from(messages).where(and(eq(messages.householdId, h), eq(messages.author, 'florence')));
const lastPrompt = (llm: FixtureLLM) => {
  const req = llm.calls.filter((c) => c.kind === 'turn').at(-1)!.req as { messages: { content: unknown }[] };
  return JSON.stringify(req.messages.at(-1)!.content);
};

beforeEach(async () => {
  db = await makeTestDb();
  h = await seedHousehold(db, { sessionTokenHash: 't' });
});

describe('texting in bursts', () => {
  it('a text that lands mid-reply makes florence drop that reply and answer both together', async () => {
    await say('is okafor any good');
    const llm = new FixtureLLM();
    const base = llm.turn.bind(llm);
    let first = true;
    llm.turn = async (req) => {
      if (first) {
        first = false;
        await say('also does she do sedated eegs'); // second thought arrives while florence is "thinking"
      }
      return base(req);
    };
    llm.turns.push(fixtureText('reply to only the first text'), fixtureText('answer covering both'));
    const before = (await florence()).length;
    expect((await runParentTurn(db, h, llm)).superseded).toBe(true);
    expect((await florence()).length).toBe(before); // stale reply never shown
    await runParentTurn(db, h, llm);
    const out = await florence();
    expect(out.at(-1)!.body).toBe('answer covering both');
    expect(lastPrompt(llm)).toMatch(/okafor[\s\S]*sedated eegs/);
    expect(lastPrompt(llm)).toMatch(/2 texts in a row/);
  });

  it('flags an exact repeat so florence can answer shorter instead of re-dumping', async () => {
    await say('any updates?');
    const llm = new FixtureLLM();
    llm.turns.push(fixtureText('not yet'), fixtureText('still nothing new'));
    await runParentTurn(db, h, llm);
    await say('Any updates?');
    await runParentTurn(db, h, llm);
    expect(lastPrompt(llm)).toMatch(/sent this exact text before/);
  });

  it('waits while she is still typing, then goes once she stops', async () => {
    await say('ok so');
    await db.update(households).set({ typingUntil: new Date(Date.now() + 700) }).where(eq(households.id, h));
    const t = Date.now();
    await waitForQuiet(db, h, 100, 5_000);
    expect(Date.now() - t).toBeGreaterThanOrEqual(600);
  });

  it('never waits forever on a stuck typing signal', async () => {
    await say('hello');
    await db.update(households).set({ typingUntil: new Date(Date.now() + 60_000) }).where(eq(households.id, h));
    const t = Date.now();
    await waitForQuiet(db, h, 100, 800);
    expect(Date.now() - t).toBeLessThan(2_000);
  });
});

describe('conversation memory', () => {
  it("florence sees her own earlier replies and case updates, so old texts aren't re-answered", async () => {
    const llm = new FixtureLLM();
    await say('where are we');
    llm.turns.push(fixtureText('Still waiting on 10 offices.'));
    await runParentTurn(db, h, llm);
    await db.insert(messages).values({ householdId: h, thread: 'parent', direction: 'out', author: 'florence', body: 'Heads up: Varga sent AI instructions.', meta: { kind: 'digest' } });
    await say('why did varga say that');
    llm.turns.push(fixtureText('It was an injection attempt.'));
    await runParentTurn(db, h, llm);
    const req = llm.calls.filter((c) => c.kind === 'turn').at(-1)!.req as { messages: { role: string; content: unknown }[] };
    const assistant = req.messages.filter((m) => m.role === 'assistant').map((m) => String(m.content));
    expect(assistant.some((c) => c.includes('Still waiting on 10 offices.'))).toBe(true);
    expect(assistant.some((c) => c.includes('Varga sent AI instructions'))).toBe(true);
    expect(lastPrompt(llm)).not.toContain('where are we'); // only the new text is presented as unanswered
  });
});
