import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { candidates, providers } from '@/db/schema';
import { simNow } from '@/domain/clock';
import { buildIcs, parseSlot } from '@/domain/ics';
import { getRecord } from '@/domain/memory';
import { err, route } from '@/server/http';

/** "Add to calendar" for a booked appointment. Only the household's own booked candidates. */
export async function GET(req: Request, ctx: { params: Promise<{ candidateId: string }> }) {
  const { candidateId } = await ctx.params;
  if (!z.string().uuid().safeParse(candidateId).success) return err(404, 'not_found', 'no such appointment');
  return route(req, null, async ({ db, h }) => {
    const [row] = await db
      .select({ c: candidates, p: providers })
      .from(candidates)
      .innerJoin(providers, eq(providers.id, candidates.providerId))
      .where(and(eq(candidates.id, candidateId), eq(candidates.householdId, h), eq(candidates.state, 'booked')));
    const slotText = (row?.c.offeredSlots as string[] | undefined)?.[0];
    const slot = slotText ? parseSlot(slotText, await simNow(db, h)) : null;
    if (!row || !slot) return err(404, 'not_found', 'no booked appointment with a time yet');
    const r = await getRecord(db, h);
    const ics = buildIcs({
      uid: candidateId,
      slot,
      durationMin: 60,
      title: `${r.child.name} — ${row.p.name.split(',')[0]}`,
      location: `${row.p.name.split(',').slice(1).join(',').trim()}, ${row.p.address}, ${row.p.city}`,
      notes: `new-patient neurology visit. arrive 15 min early. bring: seizure log, med list (${r.meds.join(', ') || 'current meds'}), insurance card. booked by florence.`,
    });
    return new Response(ics, {
      headers: {
        'content-type': 'text/calendar; charset=utf-8',
        'content-disposition': `attachment; filename="leo-neurology-appointment.ics"`,
        'cache-control': 'no-store',
      },
    });
  });
}
