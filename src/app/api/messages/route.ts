import { after, NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { messages } from '@/db/schema';
import { err, getLLM, route } from '@/server/http';
import { hit } from '@/server/limits';
import { processHousehold } from '@/server/turns';

export const maxDuration = 60;
const MAX = 4000;
const Body = z.object({ clientMsgId: z.string().uuid(), body: z.string() }).strict();

export async function POST(req: Request) {
  return route(req, Body, async ({ db, h, input }) => {
    const text = input.body.trim();
    if (!text) return err(400, 'empty', 'looks like that was empty.');
    if (text.length > MAX) return err(413, 'too_long', `that's a lot of text — can you send it in pieces under ${MAX} characters?`);
    // Idempotent on the device-generated id: retries and double taps return the original message.
    const [existing] = await db
      .select({ seq: messages.seq })
      .from(messages)
      .where(and(eq(messages.householdId, h), eq(messages.clientMsgId, input.clientMsgId)));
    if (existing) return NextResponse.json({ seq: existing.seq }, { status: 202 });
    if (!(await hit(db, h, 'parent_msg'))) return err(429, 'slow_down', "you're sending a lot quickly — give me a moment to catch up.");
    const [m] = await db
      .insert(messages)
      .values({ householdId: h, thread: 'parent', direction: 'in', author: 'dana', body: text, clientMsgId: input.clientMsgId })
      .onConflictDoNothing()
      .returning({ seq: messages.seq });
    after(() => processHousehold(db, h, getLLM()));
    return NextResponse.json({ seq: m?.seq ?? 0 }, { status: 202 });
  });
}
