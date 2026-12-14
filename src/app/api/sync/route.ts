import { after, NextResponse } from 'next/server';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { messages } from '@/db/schema';
import { getLLM, route } from '@/server/http';
import { processHousehold } from '@/server/turns';
import { buildSync } from '@/server/views';

export const maxDuration = 60;

export async function GET(req: Request) {
  return route(req, null, async ({ db, h }) => {
    const after_ = Number(new URL(req.url).searchParams.get('after') ?? 0);
    const res = await buildSync(db, h, Number.isFinite(after_) && after_ >= 0 ? after_ : 0);
    // Lazy scheduler: every sync lets the case engine advance, and retries any unanswered message.
    const [{ n }] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(messages)
      .where(and(eq(messages.householdId, h), eq(messages.author, 'dana'), isNull(messages.processedAt)));
    if (!res.busy) after(() => processHousehold(db, h, getLLM(), { debounce: n > 0 }));
    return NextResponse.json(res);
  });
}
