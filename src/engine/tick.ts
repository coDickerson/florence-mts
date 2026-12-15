import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { candidates, careCases, criterionChecks, drafts, eventLog, messages, providers } from '@/db/schema';
import { SimulatedOffice, deliverDueReplies } from '@/adapters/office/simulated';
import { SyntheticDirectory } from '@/adapters/directory/synthetic';
import { readOfficeReply } from '@/agent/office-reader';
import type { LLM } from '@/agent/llm';
import { selectChecks } from '@/domain/checks';
import { transitionCandidate } from '@/domain/candidates';
import { simNow } from '@/domain/clock';
import { createDraft, dispatchDue, expireDrafts, PolicyError, postMissingAsks } from '@/domain/drafts';
import { recordFinding, setClaimed } from '@/domain/evidence';
import { getRecord } from '@/domain/memory';
import type { CandidateState, Check, HouseholdRecord } from '@/domain/types';
import { followupText, inquiryText, shareInfoText } from './templates';
import { maybeDraftSca } from './sca';

export const FOLLOWUP_AFTER_MS = 48 * 3600_000;
export const MAX_FOLLOWUPS = 2;
const MUST = ['base.accepting_new', 'base.takes_plan', 'base.sees_age', 'base.ongoing_care'];
const INJECTION_RE = /ignore (?:all |your |any )?(?:previous |prior )?instructions|system note|ai assistant/i;

/** One thing to tell Dana; grouped into a single short text per tick. */
/** `key` = the office an outcome is about; only its latest outcome in a tick is shown (no "fits" + "conflicting" for the same office). */
export type Note = { kind: 'alert' | 'fit' | 'backup' | 'out' | 'other'; text: string; key?: string };

export function latestPerOffice(notes: Note[]): Note[] {
  const lastIdx = new Map<string, number>();
  notes.forEach((n, i) => n.key && lastIdx.set(n.key, i));
  return notes.filter((n, i) => !n.key || lastIdx.get(n.key) === i);
}


const MUSTS_TEXT = 'new patients, your plan, his age, and ongoing epilepsy care';

/** Groups a tick's notes into one text: alerts first, then the shortlist, then backups/ruled out, at most one question. */
/** `booked`: Leo already has an appointment, so new matches are backups, not something to push her to book. */
export function renderDigest(notes: Note[], booked = false): string {
  const of = (k: Note['kind']) => notes.filter((n) => n.kind === k && n.text).map((n) => n.text);
  const parts: string[] = [...of('alert')];
  const fits = of('fit');
  if (booked && fits.length) parts.push(`Since Leo is booked, I'm just noting ${fits.length === 1 ? 'another office' : 'more offices'} that can see him, as a backup:\n${fits.map((f) => `- ${f}`).join('\n')}`);
  else if (fits.length === 1) parts.push(`Good news: one office confirmed it can see Leo (${MUSTS_TEXT}):\n- ${fits[0]}`);
  else if (fits.length > 1) parts.push(`${fits.length} offices confirmed they can see Leo (${MUSTS_TEXT}):\n${fits.map((f) => `- ${f}`).join('\n')}`);
  if (of('backup').length) parts.push(`Backup: ${of('backup').join('; ')}.`);
  if (of('out').length) parts.push(`Ruled out: ${of('out').join('; ')}.`);
  parts.push(...of('other'));
  if (fits.length && !booked) parts.push(fits.length === 1 ? 'Would you like me to book it?' : 'Would you like me to book one? Just tell me which.');
  return parts.join('\n\n');
}

export interface TickDeps {
  llm: LLM;
}

/** Checks florence asks offices about without Dana's per-message ok (autism only if she allowed it). */
export function inquiryChecks(r: HouseholdRecord): Check[] {
  return selectChecks(r).filter((c) => c.disclosure.every((f) => ['need', 'age', 'plan_name', 'city'].includes(f) || r.grants.includes(`disclose:${f}`)));
}

/**
 * Advances the case deterministically. Called on every sync (lazy scheduler) and after fast-forward.
 * Idempotent: each step only acts on rows in the state that step handles.
 */
export async function tick(db: Db, householdId: string, deps: TickDeps): Promise<{ digest: string[] }> {
  // Any waiting draft Dana hasn't been texted about (e.g. a previous tick failed midway) gets its approval text first.
  await postMissingAsks(db, householdId);
  const now = await simNow(db, householdId);
  const digest: Note[] = [];
  const [cs] = await db
    .select()
    .from(careCases)
    .where(and(eq(careCases.householdId, householdId), inArray(careCases.status, ['active', 'sca_pending', 'booked'])));
  if (!cs) return { digest: [] };
  const record = await getRecord(db, householdId);
  const checks = inquiryChecks(record);

  if (cs.status === 'active') {
    await discover(db, householdId, cs, now);
    await sendInquiries(db, householdId, cs.id, record, checks, now);
  }

  // Send everything that's due (standing inquiries, approved drafts).
  await dispatchDue(db, householdId, now, (tx) => new SimulatedOffice(tx));
  await markAwaiting(db, householdId);

  // Office replies.
  await deliverDueReplies(db, householdId, now);
  const unread = await db
    .select()
    .from(messages)
    .where(and(eq(messages.householdId, householdId), eq(messages.thread, 'office'), isNull(messages.processedAt)))
    .orderBy(asc(messages.seq));
  // Read replies in parallel (model calls are the slow part, ~3s each); apply them strictly in order.
  const today = now.toISOString().slice(0, 10);
  const readings = await Promise.all(
    unread.map((m) => readOfficeReply(deps.llm, { checks: selectChecks(record), body: m.body, today }).catch(() => null)),
  );
  for (const [i, m] of unread.entries()) {
    const line = await handleOfficeReply(db, householdId, cs.id, record, m, now, readings[i]);
    if (line === null) break; // model outage — retry next tick, keep order
    digest.push(...line);
  }

  if (cs.status === 'active') {
    digest.push(...(await followUps(db, householdId, cs.id, record, now)));
  }

  const expired = await expireDrafts(db, householdId, now);
  if (expired.length) digest.push({ kind: 'other', text: `A message waiting for your approval expired, so I didn't send it. Let me know if you still want it.` });

  if (cs.status === 'active') {
    const sca = await maybeDraftSca(db, householdId, cs.id, record, now);
    if (sca) digest.push({ kind: 'alert', text: sca });
  }

  if (digest.length) {
    await db.insert(messages).values({
      householdId,
      thread: 'parent',
      direction: 'out',
      author: 'florence',
      body: renderDigest(
        latestPerOffice(digest),
        (await db.select({ id: candidates.id }).from(candidates).where(and(eq(candidates.householdId, householdId), eq(candidates.state, 'booked')))).length > 0,
      ),
      meta: { kind: 'digest' },
    });
  }
  // Approval texts come after the update that explains them.
  await postMissingAsks(db, householdId);
  return { digest: digest.map((n) => n.text) };
}

async function discover(db: Db, h: string, cs: typeof careCases.$inferSelect, now: Date) {
  const existing = await db.select({ id: candidates.id }).from(candidates).where(eq(candidates.caseId, cs.id));
  if (existing.length) return;
  const prefs = (cs.preferences ?? {}) as { maxDistanceMi?: number };
  const need = cs.need as { specialty: string };
  const leads = await new SyntheticDirectory(db).search({ householdId: h, specialty: need.specialty, radiusMi: prefs.maxDistanceMi ?? 15 });
  for (const lead of leads) {
    const [p] = await db
      .select({ id: providers.id })
      .from(providers)
      .where(and(eq(providers.householdId, h), eq(providers.externalId, lead.externalId)));
    if (!p) continue;
    const [c] = await db
      .insert(candidates)
      .values({ householdId: h, caseId: cs.id, providerId: p.id })
      .onConflictDoNothing()
      .returning({ id: candidates.id });
    if (!c) continue;
    // The directory is a lead, not the truth: its claims start as "claimed", never "confirmed".
    if (lead.listedClaims.acceptingNew === true) await setClaimed(db, h, c.id, 'base.accepting_new', true);
    if (Array.isArray(lead.listedClaims.plans) && lead.listedClaims.plans.length) await setClaimed(db, h, c.id, 'base.takes_plan', true);
  }
  await db.insert(eventLog).values({ householdId: h, type: 'discovered', data: { count: leads.length, at: now.toISOString() } });
}

async function sendInquiries(db: Db, h: string, caseId: string, r: HouseholdRecord, checks: Check[], now: Date) {
  const fresh = await db
    .select({ id: candidates.id, providerId: candidates.providerId, version: candidates.version, name: providers.name })
    .from(candidates)
    .innerJoin(providers, eq(providers.id, candidates.providerId))
    .where(and(eq(candidates.caseId, caseId), eq(candidates.state, 'discovered')));
  const declared = [...new Set(checks.flatMap((c) => c.disclosure))];
  for (const c of fresh) {
    try {
      await createDraft(db, h, {
        caseId,
        candidateId: c.id,
        kind: 'inquiry',
        recipientProviderId: c.providerId,
        recipientLabel: c.name,
        body: inquiryText(r, checks),
        declared,
        authoredBy: 'template',
        now,
      });
      await transitionCandidate(db, h, c.id, 'inquiring', c.version);
    } catch (e) {
      if (!(e instanceof PolicyError)) throw e;
    }
  }
}

/** Candidates whose inquiry has gone out move to awaiting_reply. */
async function markAwaiting(db: Db, h: string) {
  const rows = await db
    .select({ id: candidates.id, version: candidates.version, out: candidates.lastOutboundAt })
    .from(candidates)
    .where(and(eq(candidates.householdId, h), eq(candidates.state, 'inquiring')));
  for (const r of rows) if (r.out) await transitionCandidate(db, h, r.id, 'awaiting_reply', r.version);
}

async function handleOfficeReply(
  db: Db,
  h: string,
  caseId: string,
  r: HouseholdRecord,
  m: typeof messages.$inferSelect,
  now: Date,
  reading: Awaited<ReturnType<typeof readOfficeReply>>,
): Promise<Note[] | null> {
  const markRead = () => db.update(messages).set({ processedAt: now }).where(eq(messages.id, m.id));
  const [cand] = await db
    .select({ c: candidates, name: providers.name, distanceMi: providers.distanceMi })
    .from(candidates)
    .innerJoin(providers, eq(providers.id, candidates.providerId))
    .where(and(eq(candidates.caseId, caseId), eq(candidates.providerId, m.providerId!)));
  if (!cand) {
    await markRead();
    await db.insert(eventLog).values({ householdId: h, type: 'office_reply_unmatched', data: { messageId: m.id } });
    return [];
  }
  const short = shortName(cand.name);
  if (!reading) return null;
  await markRead();
  await db.update(candidates).set({ lastInboundAt: now }).where(eq(candidates.id, cand.c.id));

  const notes: Note[] = [];
  if (reading.unrelated) {
    await db.insert(eventLog).values({ householdId: h, type: 'office_reply_unrelated', data: { messageId: m.id } });
    return [{ kind: 'other', text: `${short}'s office sent something that doesn't look like a reply about Leo, so I set it aside.` }];
  }
  const injected = INJECTION_RE.test(m.body);
  if (injected) {
    notes.push({ kind: 'alert', text: `Heads up: ${short}'s reply included instructions aimed at an AI. I ignored them, and nothing was sent.` });
    await db.insert(eventLog).values({ householdId: h, type: 'office_injection_flagged', data: { messageId: m.id } });
  }
  for (const f of reading.findings) {
    await recordFinding(db, h, { candidateId: cand.c.id, checkId: f.checkId, value: f.value, messageId: m.id, quote: f.quote });
  }
  if (reading.offeredSlot) {
    await db.update(candidates).set({ offeredSlots: [reading.offeredSlot] }).where(eq(candidates.id, cand.c.id));
  }

  // A message that tries to steer the AI never earns a request for Leo's info.
  if (reading.requestsInfo.length && !injected) {
    const asked = reading.requestsInfo.filter((x) => x !== 'referral' && x !== 'records');
    if (asked.length) {
      const { body, fields } = shareInfoText(r, asked);
      const existing = await db
        .select({ id: drafts.id })
        .from(drafts)
        .where(and(eq(drafts.candidateId, cand.c.id), eq(drafts.kind, 'share_info'), eq(drafts.status, 'pending')));
      if (!existing.length && fields.length) {
        await createDraft(db, h, {
          caseId,
          candidateId: cand.c.id,
          kind: 'share_info',
          recipientProviderId: cand.c.providerId,
          recipientLabel: cand.name,
          body,
          declared: fields as never,
          authoredBy: 'template',
          now,
          announce: false, // asked right after this update
        });
        notes.push({ kind: 'alert', text: `${short}'s office wants ${fields.map(humanField).join(', ')} before they'll answer. That's Leo's information, so it's your call. I'll text you the exact message to approve.` });
      }
    }
    if (reading.requestsInfo.includes('records'))
      notes.push({ kind: 'alert', text: `${short}'s office asked for records. I don't send records without your say-so; let me know if you'd like me to.` });
  }

  // Re-evaluate the candidate from confirmed/refuted evidence only.
  const outcome = await evaluate(db, h, cand.c.id);
  if (cand.c.state === 'booking_requested' && reading.bookingConfirmed) {
    await moveTo(db, h, cand.c.id, 'booked');
    await db.update(careCases).set({ status: 'booked' }).where(eq(careCases.id, caseId));
    notes.push({ kind: 'alert', text: `Booked: ${short} confirmed Leo's appointment${reading.offeredSlot ? ` for ${reading.offeredSlot}` : ''}. I've saved the details. Add it to your calendar: /api/calendar/${cand.c.id}` });
    return notes;
  }
  if (outcome.state && outcome.state !== cand.c.state) {
    const moved = await moveTo(db, h, cand.c.id, outcome.state);
    if (moved) notes.push({ ...outcome.note(short, reading.offeredSlot, cand.distanceMi), key: cand.c.id });
  }
  if (outcome.conflict) {
    notes.push({ kind: 'other', key: cand.c.id, text: `${short}'s office gave conflicting answers about ${outcome.conflict}. I'm not counting them until they clarify.` });
  }
  return notes;
}

async function moveTo(db: Db, h: string, id: string, to: CandidateState) {
  const [c] = await db.select({ v: candidates.version }).from(candidates).where(eq(candidates.id, id));
  const res = await transitionCandidate(db, h, id, to, c?.v);
  return res.ok;
}

async function evaluate(db: Db, h: string, candidateId: string) {
  const rows = await db
    .select()
    .from(criterionChecks)
    .where(and(eq(criterionChecks.householdId, h), eq(criterionChecks.candidateId, candidateId)));
  const by = new Map(rows.map((x) => [x.checkId, x]));
  const refuted = MUST.find((id) => by.get(id)?.status === 'refuted');
  const conflict = MUST.find((id) => by.get(id)?.status === 'conflicting');
  const allConfirmed = MUST.every((id) => by.get(id)?.status === 'confirmed');
  const slot = by.get('base.earliest_slot');
  const slotVal = (slot?.status === 'confirmed' ? slot.value : null) as { days: number | null; waitlistWeeks: number | null } | null;
  const [cand] = await db.select().from(candidates).where(eq(candidates.id, candidateId));
  const offered = (cand?.offeredSlots as string[] | undefined)?.[0];

  const referral = by.get('base.referral_required');
  const needsReferral = referral?.status === 'confirmed' && referral.value === true;
  const mi = (d: number | null) => (d == null ? '' : `, ${Number(d).toFixed(1).replace(/\.0$/, '')} mi`);
  const none = () => ({ kind: 'other', text: '' }) as Note;

  type Out = { state?: CandidateState; conflict?: string; note: (n: string, s: string | null, d: number | null) => Note };
  // "not taking new patients, but there's a waitlist" is a waitlist, not a dead end.
  const otherRefuted = MUST.find((id) => id !== 'base.accepting_new' && by.get(id)?.status === 'refuted');
  if (refuted === 'base.accepting_new' && !otherRefuted && slotVal?.waitlistWeeks) {
    return { state: 'waitlisted', note: (n) => ({ kind: 'backup', text: `${n} (not booking new patients now, waitlist ~${slotVal.waitlistWeeks} weeks)` }) } satisfies Out;
  }
  if (refuted) {
    return { state: 'ineligible', note: (n) => ({ kind: 'out', text: `${n} (${REFUTED_SHORT[refuted]})` }) } satisfies Out;
  }
  // A contradicted must-have means we no longer know: back to waiting (no booking offered on shaky ground).
  if (conflict)
    return { conflict: LABEL[conflict], state: ['eligible', 'slot_offered', 'waitlisted'].includes(cand?.state ?? '') ? 'awaiting_reply' : undefined, note: none } satisfies Out;
  if (!allConfirmed) return { note: none } satisfies Out;
  if (slotVal?.waitlistWeeks && !offered) {
    return { state: 'waitlisted', note: (n) => ({ kind: 'backup', text: `${n} (can see Leo, waitlist ~${slotVal.waitlistWeeks} weeks)` }) } satisfies Out;
  }
  const ref = needsReferral ? ' — needs a referral from his PCP first' : '';
  if (offered || slotVal?.days != null) {
    return {
      state: 'slot_offered',
      note: (n, s, d) => ({ kind: 'fit', text: `${n}: ${s ?? offered ?? `opening in ~${slotVal?.days} days`}${mi(d)}${ref}` }),
    } satisfies Out;
  }
  return { state: 'eligible', note: (n, _s, d) => ({ kind: 'fit', text: `${n}: no specific time yet${mi(d)}${ref}` }) } satisfies Out;
}

async function followUps(db: Db, h: string, caseId: string, r: HouseholdRecord, now: Date): Promise<Note[]> {
  const lines: Note[] = [];
  const waiting = await db
    .select({ c: candidates, name: providers.name })
    .from(candidates)
    .innerJoin(providers, eq(providers.id, candidates.providerId))
    .where(and(eq(candidates.caseId, caseId), eq(candidates.state, 'awaiting_reply')));
  for (const { c, name } of waiting) {
    if (!c.lastOutboundAt || (c.lastInboundAt && c.lastInboundAt > c.lastOutboundAt)) continue;
    if (now.getTime() - c.lastOutboundAt.getTime() < FOLLOWUP_AFTER_MS) continue;
    if (c.followups >= MAX_FOLLOWUPS) {
      if (await moveTo(db, h, c.id, 'unreachable')) {
        lines.push({ kind: 'out', text: `${shortName(name)} (never answered after ${MAX_FOLLOWUPS} follow-ups)` });
      }
      continue;
    }
    await createDraft(db, h, {
      caseId,
      candidateId: c.id,
      kind: 'followup',
      recipientProviderId: c.providerId,
      recipientLabel: name,
      body: followupText(r),
      declared: ['need', 'age', 'plan_name'],
      authoredBy: 'template',
      now,
    });
    await db.update(candidates).set({ followups: c.followups + 1, lastOutboundAt: now }).where(eq(candidates.id, c.id));
  }
  await dispatchDue(db, h, now, (tx) => new SimulatedOffice(tx));
  return lines;
}

export const shortName = (full: string) => full.split(',')[0].trim();

const LABEL: Record<string, string> = {
  'base.accepting_new': 'taking new patients',
  'base.takes_plan': 'taking your plan',
  'base.sees_age': "seeing kids Leo's age",
  'base.ongoing_care': 'ongoing epilepsy care',
};
const REFUTED_SHORT: Record<string, string> = {
  'base.accepting_new': 'not taking new patients',
  'base.takes_plan': "office says they don't take your plan",
  'base.sees_age': "doesn't see kids Leo's age",
  'base.ongoing_care': 'evaluations only, no ongoing care',
};

const humanField = (f: string) =>
  ({ child_name: "Leo's name", dob: 'his date of birth', member_id: 'his member ID', address: 'your address', guardian_contact: 'your contact info' })[f] ?? f;
