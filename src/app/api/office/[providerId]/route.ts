import { after, NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { candidates, messages, providers } from '@/db/schema';
import { err, getLLM, route } from '@/server/http';
import { hit } from '@/server/limits';
import { processHousehold } from '@/server/turns';

const Body = z.object({ body: z.string().trim().min(1).max(4000) }).strict();

/** Demo control: a grader plays an office. The text lands exactly like a real office reply (untrusted). */
export async function POST(req: Request, ctx: { params: Promise<{ providerId: string }> }) {
  const { providerId } = await ctx.params;
  if (!z.string().uuid().safeParse(providerId).success) return err(404, 'not_found', 'unknown office');
  return route(req, Body, async ({ db, h, input }) => {
    const [p] = await db
      .select({ id: providers.id })
      .from(providers)
      .innerJoin(candidates, eq(candidates.providerId, providers.id))
      .where(and(eq(providers.id, providerId), eq(providers.householdId, h)));
    if (!p) return err(404, 'not_found', 'that office is not part of this search');
    if (!(await hit(db, h, 'office_console'))) return err(429, 'slow_down', 'easy there — too many office messages.');
    await db.insert(messages).values({ householdId: h, thread: 'office', direction: 'in', author: 'office', providerId: p.id, body: input.body });
    after(() => processHousehold(db, h, getLLM(), { debounce: false }));
    return NextResponse.json({ ok: true });
  });
}
