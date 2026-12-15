import { NextResponse } from 'next/server';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { eventLog, households } from '@/db/schema';
import { err, getLLM, route } from '@/server/http';
import { resetHousehold } from '@/server/session';
import { processHousehold } from '@/server/turns';

export const maxDuration = 60;
const FF = z.object({ hours: z.number().int().min(1).max(72) }).strict();

export async function POST(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  if (action === 'fast-forward') {
    return route(req, FF, async ({ db, h, input }) => {
      // Make sure outreach has gone out first, so skipping ahead always has replies to show.
      await processHousehold(db, h, getLLM(), { debounce: false, waitMs: 25_000 });
      await db
        .update(households)
        .set({ simClockOffsetMs: sql`${households.simClockOffsetMs} + ${input.hours * 3600_000}` })
        .where(eq(households.id, h));
      // Logged so every message's case time can be reconstructed (timestamps in the thread).
      await db.insert(eventLog).values({ householdId: h, type: 'fast_forward', data: { ms: input.hours * 3600_000 } });
      await processHousehold(db, h, getLLM(), { debounce: false, waitMs: 25_000 }); // advance now so the effect is visible
      return NextResponse.json({ ok: true });
    });
  }
  if (action === 'reset') {
    return route(req, null, async ({ db }) => {
      await resetHousehold(db);
      return NextResponse.json({ ok: true });
    });
  }
  return err(404, 'not_found', 'unknown action');
}
