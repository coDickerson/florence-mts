import { and, asc, eq, lte } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { messages, providers, simReplies } from '@/db/schema';
import { personaById, type Persona } from './personas';
import { templatePhraser, type OfficeIntent, type Phraser } from './phrasing';
import type { OfficeChannel } from './types';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const HOUR_MS = 3_600_000;
const PLAN_NAME = 'golden bay medi-cal';

/** e.g. "Tue Jan 13, 9:30am" (UTC, so output is reproducible). */
export function formatSlot(d: Date): string {
  return `${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, 9:30am`;
}

const MON = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?';
const DOB_RE = new RegExp(`\\b(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2}/\\d{1,2}/\\d{2,4}|${MON}\\s+\\d{1,2},?\\s+\\d{4})`, 'i');
const SLOT_RE = new RegExp(
  `(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\\.?,?\\s+)?(?:${MON}\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s*)?(?:(?:at\\s+)?\\d{1,2}(?::\\d\\d)?\\s*[ap]m)?`,
  'gi',
);

type Inbound = { kind: 'cancel' } | { kind: 'book'; slot: string } | { kind: 'dob' } | { kind: 'inquiry' };

function classify(body: string): Inbound {
  if (/cancel/i.test(body)) return { kind: 'cancel' };
  if (/book|schedule|confirm/i.test(body)) {
    const slot = (body.replace(DOB_RE, '').match(SLOT_RE) ?? []).map((s) => s.trim()).sort((a, b) => b.length - a.length)[0];
    if (slot) return { kind: 'book', slot };
  }
  if (DOB_RE.test(body)) return { kind: 'dob' };
  return { kind: 'inquiry' };
}

function truthFacts(p: Persona, now: Date): Record<string, unknown> {
  const t = p.truth;
  return {
    ...t,
    planName: PLAN_NAME,
    ages: String(p.listed.ages ?? '0-18'),
    earliestSlot: t.earliestSlotDays == null ? null : formatSlot(new Date(now.getTime() + t.earliestSlotDays * 24 * HOUR_MS)),
  };
}

export class SimulatedOffice implements OfficeChannel {
  constructor(
    private db: Db,
    private phrase: Phraser = templatePhraser,
  ) {}

  async send(msg: { householdId: string; providerId: string; draftId: string; body: string; now: Date }): Promise<void> {
    const [prov] = await this.db
      .select()
      .from(providers)
      .where(and(eq(providers.id, msg.providerId), eq(providers.householdId, msg.householdId)));
    if (!prov) throw new Error('provider not found');
    const persona = prov.personaId ? personaById(prov.personaId) : undefined;
    if (!persona || persona.behavior === 'ghost') return;

    const inbound = classify(msg.body);
    const prior = await this.db
      .select({ id: simReplies.id })
      .from(simReplies)
      .where(and(eq(simReplies.providerId, prov.id), eq(simReplies.householdId, msg.householdId)))
      .limit(1);
    const isFollowup = prior.length > 0;
    const deliverAt = new Date(msg.now.getTime() + persona.replyDelayHours * HOUR_MS);
    const out: { intent: OfficeIntent; facts: Record<string, unknown>; at: Date }[] = [];

    if (inbound.kind === 'cancel') {
      out.push({ intent: 'cancel_ack', facts: {}, at: deliverAt });
    } else if (inbound.kind === 'book') {
      out.push({ intent: 'confirm_booking', facts: { slot: inbound.slot }, at: deliverAt });
    } else if (persona.behavior === 'asks_dob' && inbound.kind !== 'dob') {
      out.push({ intent: 'ask_dob', facts: {}, at: deliverAt });
    } else {
      out.push({ intent: isFollowup ? 'answer_followup' : 'answer_inquiry', facts: truthFacts(persona, msg.now), at: deliverAt });
      if (persona.behavior === 'conflicting' && !isFollowup) {
        out.push({
          intent: 'conflict_correction',
          facts: { planName: PLAN_NAME },
          at: new Date(deliverAt.getTime() + 6 * HOUR_MS),
        });
      }
    }

    const rows = [];
    for (const o of out) {
      rows.push({
        householdId: msg.householdId,
        providerId: prov.id,
        deliverAt: o.at,
        body: await this.phrase({ persona, intent: o.intent, facts: o.facts }),
      });
    }
    await this.db.insert(simReplies).values(rows);
  }
}

/** Moves due simulated replies into the office thread. Safe to call concurrently and repeatedly. */
export async function deliverDueReplies(
  db: Db,
  householdId: string,
  now: Date,
): Promise<{ messageId: string; providerId: string }[]> {
  return db.transaction(async (tx) => {
    const due = await tx
      .select()
      .from(simReplies)
      .where(and(eq(simReplies.householdId, householdId), eq(simReplies.delivered, false), lte(simReplies.deliverAt, now)))
      .orderBy(asc(simReplies.deliverAt), asc(simReplies.id))
      .for('update', { skipLocked: true });
    const result: { messageId: string; providerId: string }[] = [];
    for (const r of due) {
      const [m] = await tx
        .insert(messages)
        .values({ householdId, thread: 'office', direction: 'in', author: 'office', providerId: r.providerId, body: r.body })
        .returning({ id: messages.id });
      await tx.update(simReplies).set({ delivered: true }).where(eq(simReplies.id, r.id));
      result.push({ messageId: m.id, providerId: r.providerId });
    }
    return result;
  });
}
