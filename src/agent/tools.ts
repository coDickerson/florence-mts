import type Anthropic from '@anthropic-ai/sdk';
import { and, desc, eq, inArray, isNull, lte } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '@/db/client';
import {
  candidates,
  careCases,
  consentGrants,
  criterionChecks,
  drafts,
  eventLog,
  ledgerEntries,
  messages,
  providers,
} from '@/db/schema';
import { checkById } from '@/domain/checks';
import { simNow } from '@/domain/clock';
import { type Draft, approveDraft, postMissingAsks, cancelDraft, createDraft, editDraft, PolicyError, rejectDraft } from '@/domain/drafts';
import { getFacts, upsertFact } from '@/domain/memory';
import { BookingError, requestBooking } from '@/engine/booking';
import { maybeDraftSca } from '@/engine/sca';
import { getRecord } from '@/domain/memory';

export interface ToolContext {
  db: Db;
  householdId: string;
  /** Dana's new messages this turn — the only text that can justify approvals or memory changes. */
  parentText: string;
  parentMessageId: string;
  /** Real time Dana sent her latest message: drafts whose text is newer than this, she hadn't seen. */
  parentSentAt: Date;
  /** Set once any tool changes state, so a failed turn is never re-run (no double actions). */
  acted?: boolean;
}

type Handler = (ctx: ToolContext, input: never) => Promise<unknown>;
interface ToolDef {
  description: string;
  schema: z.ZodObject;
  run: Handler;
}

const quoteField = z
  .string()
  .trim()
  .min(1)
  .describe("Dana's exact words from her new message that justify this action (copied verbatim)");

export const norm = (s: string) =>
  s.normalize('NFKC').toLowerCase().replace(/[\u2018\u2019\u02bc`]/g, "'").replace(/[^a-z0-9']+/g, ' ').trim();
/** The quote must be Dana's own words, on word boundaries (so "ok" can't be lifted out of "not ok" or "book"). */
const requireQuote = (ctx: ToolContext, quote: string) => {
  const q = norm(quote);
  if (!q || !` ${norm(ctx.parentText)} `.includes(` ${q} `))
    throw new ToolRefusal("quote not found in dana's message; ask her instead of assuming");
};

// Allowlist, not a denylist: the WHOLE message must be a plain yes. Anything else goes back to Dana or the button.
const YES = '(?:y|ya|yes|yeah|yep|yup|ok|okay|k|sure)';
const DO = "(?:send it|send that|book it|approve it|approve|approved|go ahead|do it|sounds good|please do|perfect|that's fine|thats fine)";
const CLEAR_YES = new RegExp(`^(?:${YES}(?: ${YES})*(?: ${DO})?|${DO})(?: please| thanks| thank you| ty)?$`);
/** A text approval needs a plain yes from Dana, with nothing else in what she sent. */
const requireClearYes = (ctx: ToolContext, text = norm(ctx.parentText)) => {
  if (ctx.parentText.includes('?') || !CLEAR_YES.test(text))
    throw new ToolRefusal('not a clear yes. ask dana to confirm which message she means, in her words');
};

/** Words naming a recipient ("dr", "okafor", "adaeze", "lakeshore"...). */
const nameWords = (label: string) =>
  norm(label)
    .split(' ')
    .filter((w) => w.length > 1);
// Kept tiny on purpose: anything else Dana writes must itself be a plain yes, or it isn't an approval.
const FILLER = new Set(['the', 'one', 'dr', 'booking', 'request']);
// Generic words that appear in office names and must never count as naming one.
const GENERIC = new Set(['dr', 'pediatric', 'neurology', 'neuro', 'child', 'children', 'childrens', "children's", 'of', 'the', 'and', 'group', 'center', 'specialty', 'family', 'associates', 'east', 'bay']);

/**
 * Which waiting draft Dana's yes is for. With one waiting, a plain yes. With several, she must name exactly one
 * recipient ("send the okafor one", "yes okafor") and say nothing else but yes.
 */
const pickApproved = (ctx: ToolContext, pend: Draft[]): { d: Draft; named: boolean } => {
  const words = norm(ctx.parentText).split(' ');
  const matched = (d: Draft) => nameWords(d.recipientLabel).filter((w) => !GENERIC.has(w) && words.includes(w));
  const named = pend.filter((d) => matched(d).length > 0);
  if (pend.length > 1 && named.length !== 1)
    throw new ToolRefusal(`ambiguous: ${pend.length} drafts are waiting. ask dana which one (name the recipients).`);
  const d = pend.length === 1 ? pend[0] : named[0];
  if (named.length && named[0].id !== d.id) throw new ToolRefusal('she named a different office than the one waiting');
  // Remove only the name words she actually used (+ "the"/"one"/"dr"); the rest must be a plain yes.
  // "send the okafor one" -> "send" (ok, she named it); "send a message to okafor" -> "send a message to" (not a yes).
  const strip = new Set([...matched(d), ...FILLER]);
  let rest = words.filter((w) => !strip.has(w)).join(' ');
  // Naming the office stands in for "it": "yes send the okafor one" reads as "yes send it".
  if (named.length) rest = rest.replace(/\bsend$/, 'send it');
  requireClearYes(ctx, rest);
  return { d, named: named.length > 0 };
};

export class ToolRefusal extends Error {}

const pendingDrafts = (db: Db, h: string) =>
  db
    .select()
    .from(drafts)
    .where(and(eq(drafts.householdId, h), eq(drafts.status, 'pending')))
    .orderBy(desc(drafts.createdAt));

/**
 * Every rule a text approval must pass, in one place: the approve_pending_draft tool and the no-model fast path
 * (conversation.ts) both go through here. Returns the draft her yes is for, or throws ToolRefusal.
 */
export async function checkTextApproval(ctx: ToolContext, quote: string): Promise<Draft> {
  requireQuote(ctx, quote);
  const pend = await pendingDrafts(ctx.db, ctx.householdId);
  if (!pend.length) throw new ToolRefusal('nothing is waiting for approval');
  const { d, named } = pickApproved(ctx, pend);
  // Her yes only counts for text she was actually shown: the approval text for this exact version, sent before her reply.
  const shown = await ctx.db
    .select({ meta: messages.meta, at: messages.createdAt })
    .from(messages)
    .where(and(eq(messages.householdId, ctx.householdId), eq(messages.author, 'florence')));
  const asked = shown.some((m) => {
    const x = m.meta as { kind?: string; draftId?: string; version?: number } | null;
    return x?.kind === 'approval_ask' && x.draftId === d.id && x.version === d.version && m.at <= ctx.parentSentAt;
  });
  if (!asked) throw new ToolRefusal("she hasn't been shown this exact message yet. it will be texted to her; ask her to reply to it.");
  if (d.contentAt > ctx.parentSentAt)
    throw new ToolRefusal("this draft was written after dana's message, so her yes can't be for it. show it to her and let her approve the card.");
  // A plain yes answers florence's latest message. Unless she named the recipient, that message must be this draft's
  // approval text, or one that mentions its recipient ("I drafted a booking request for Dr. Okafor...").
  if (!named) {
    const [prev] = await ctx.db
      .select({ body: messages.body, meta: messages.meta })
      .from(messages)
      .where(
        and(
          eq(messages.householdId, ctx.householdId),
          eq(messages.thread, 'parent'),
          eq(messages.author, 'florence'),
          lte(messages.createdAt, ctx.parentSentAt),
        ),
      )
      .orderBy(desc(messages.seq))
      .limit(1);
    const x = prev?.meta as { kind?: string; draftId?: string; version?: number } | null;
    const surname = norm(d.recipientLabel.split(',')[0]).split(' ').at(-1);
    const about =
      x?.kind === 'approval_ask'
        ? x.draftId === d.id && x.version === d.version
        : !!prev && norm(prev.body).split(' ').some((w) => w.replace(/'s$/, '') === surname); // "Osei" or "Osei's"
    if (!about)
      throw new ToolRefusal(
        `florence's last message was about something else, so her yes may answer that, not this message to ${d.recipientLabel}. ask dana which she meant.`,
      );
  }
  return d;
}

const MEMORY_KEYS = ['plan', 'notes', 'availability', 'address', 'pcp', 'meds'] as const;

export const TOOLS: Record<string, ToolDef> = {
  get_status: {
    description: 'Current search: each office, its state, what is confirmed/refuted (with office quotes), and drafts waiting on Dana.',
    schema: z.object({}),
    run: async ({ db, householdId: h }) => {
      const [cs] = await db.select().from(careCases).where(eq(careCases.householdId, h));
      const rows = await db
        .select({ id: candidates.id, state: candidates.state, name: providers.name, distanceMi: providers.distanceMi, slots: candidates.offeredSlots })
        .from(candidates)
        .innerJoin(providers, eq(providers.id, candidates.providerId))
        .where(eq(candidates.householdId, h));
      const checks = await db.select().from(criterionChecks).where(eq(criterionChecks.householdId, h));
      const pend = await pendingDrafts(db, h);
      // An office is an option only once it has answered in its own words; directory listings are often wrong.
      const answered = new Set(checks.filter((c) => ['confirmed', 'refuted', 'conflicting'].includes(c.status)).map((c) => c.candidateId));
      if (answered.size === 0) {
        return {
          caseStatus: cs?.status,
          need: cs?.need,
          preferences: cs?.preferences,
          officesAsked: rows.map((r) => r.name),
          options:
            'none yet. no office has answered, so there are no options to list: directory listings are often wrong. do not list offices, distances or "closest" ones as options. say how many offices you asked and that you will text her when they answer.',
          waitingOnDana: pend.map((d) => ({ draftId: d.id, kind: d.kind, to: d.recipientLabel, version: d.version, body: d.body, reasons: d.tierReasons })),
        };
      }
      return {
        caseStatus: cs?.status,
        need: cs?.need,
        preferences: cs?.preferences,
        offices: rows.map((r) => ({
          candidateId: r.id,
          name: r.name,
          distanceMi: r.distanceMi,
          state: r.state,
          offeredSlots: r.slots,
          checks: checks
            .filter((c) => c.candidateId === r.id && c.status !== 'unknown')
            .map((c) => ({ check: checkById(c.checkId)?.label ?? c.checkId, status: c.status, quote: c.evidenceQuote })),
        })),
        // body included so florence can quote or edit a card precisely (Dana sees this exact text on the card).
        waitingOnDana: pend.map((d) => ({ draftId: d.id, kind: d.kind, to: d.recipientLabel, version: d.version, body: d.body, reasons: d.tierReasons })),
        // Approved by Dana, queued in the outbox (undo window) or just sent. Not "waiting on Dana" and not "nothing sent".
        approvedByDana: (
          await db.select().from(drafts).where(and(eq(drafts.householdId, h), inArray(drafts.status, ['approved', 'sent'])))
        )
          .filter((d) => d.tier === 'explicit')
          .map((d) => ({ draftId: d.id, kind: d.kind, to: d.recipientLabel, status: d.status === 'approved' ? 'approved, goes out within 30 seconds of approval unless she says undo' : 'sent' })),
        stateMeanings: { booking_requested: 'a booking request was drafted for this office; see waitingOnDana / approvedByDana for where it is. if it is in neither, it was rejected or undone and request_booking can draft it again' },
      };
    },
  },
  get_ledger: {
    description: "Everything florence has sent in Dana's name: when, to whom, exact text, what it shared, and why it was allowed.",
    schema: z.object({}),
    run: async ({ db, householdId: h }) =>
      (await db.select().from(ledgerEntries).where(eq(ledgerEntries.householdId, h)).orderBy(desc(ledgerEntries.sentAt)).limit(30)).map(
        (l) => ({ sentAt: l.sentAt, to: l.recipientLabel, body: l.body, shared: l.disclosed, basis: l.basis }),
      ),
  },
  get_record: {
    description: 'What florence knows about the family, each fact with its source.',
    schema: z.object({}),
    run: async ({ db, householdId: h }) => getFacts(db, h),
  },
  update_memory: {
    description: "Record a fact Dana just told you (e.g. new insurance, availability like 'mornings only', corrections). Plan changes reset plan checks.",
    schema: z.object({ key: z.enum(MEMORY_KEYS), value: z.string().min(1).max(500), quote: quoteField }),
    run: async (ctx, input: { key: (typeof MEMORY_KEYS)[number]; value: string; quote: string }) => {
      requireQuote(ctx, input.quote);
      const value = input.key === 'plan' ? { name: input.value, memberId: (await getRecord(ctx.db, ctx.householdId)).plan.memberId } : input.value;
      const r = await upsertFact(ctx.db, ctx.householdId, {
        subject: 'child',
        key: input.key,
        value,
        sourceType: 'parent_message',
        sourceRef: `message:${ctx.parentMessageId}`,
      });
      return { saved: true, invalidatedChecks: r.invalidatedChecks };
    },
  },
  approve_pending_draft: {
    description:
      "Approve a waiting draft because Dana clearly said yes to it in words. With one waiting, a plain yes. With several, only if she names one recipient (e.g. send the okafor one); otherwise ask her which. 'yes but change X' is an edit, not an approval.",
    schema: z.object({ draftId: z.string().uuid(), quote: quoteField }),
    run: async (ctx, input: { draftId: string; quote: string }) => {
      const d = await checkTextApproval(ctx, input.quote);
      if (d.id !== input.draftId) throw new ToolRefusal('that is not the draft she said yes to');
      const now = await simNow(ctx.db, ctx.householdId);
      const r = await approveDraft(ctx.db, ctx.householdId, { draftId: d.id, version: d.version, bodyHash: d.bodyHash, via: 'text', now });
      return r.ok
        ? { ...r, to: d.recipientLabel, sending: 'not sent yet: it goes out in 30 seconds; she can reply "undo" until then. say that, not "sent".' }
        : r;
    },
  },
  reject_draft: {
    description: "Don't send a waiting draft (Dana said no).",
    schema: z.object({ draftId: z.string().uuid(), quote: quoteField }),
    run: async (ctx, input: { draftId: string; quote: string }) => {
      requireQuote(ctx, input.quote);
      return rejectDraft(ctx.db, ctx.householdId, input.draftId, await simNow(ctx.db, ctx.householdId));
    },
  },
  cancel_message: {
    description: 'Stop something florence was going to send: "undo", "stop", "wait don\'t send that". Approved messages wait 30 seconds before going out (see approvedByDana in get_status). If it already went out, the result says so — tell Dana honestly.',
    schema: z.object({ draftId: z.string().uuid(), quote: quoteField }),
    run: async (ctx, input: { draftId: string; quote: string }) => {
      requireQuote(ctx, input.quote);
      return cancelDraft(ctx.db, ctx.householdId, input.draftId, await simNow(ctx.db, ctx.householdId));
    },
  },
  edit_draft: {
    description: "Change a waiting draft's text as Dana asked. Creates a new version she must approve.",
    schema: z.object({ draftId: z.string().uuid(), newBody: z.string().min(1).max(3000), expectedVersion: z.number().int() }),
    run: async (ctx, input: { draftId: string; newBody: string; expectedVersion: number }) => {
      const d = await editDraft(ctx.db, ctx.householdId, input.draftId, input.newBody, input.expectedVersion, await simNow(ctx.db, ctx.householdId));
      return { draftId: d.id, version: d.version, needsApproval: true };
    },
  },
  request_booking: {
    description: 'Draft a booking request for the time an office offered (Dana must approve the exact text). Use when Dana wants that slot.',
    schema: z.object({ candidateId: z.string().uuid(), quote: quoteField }),
    run: async (ctx, input: { candidateId: string; quote: string }) => {
      requireQuote(ctx, input.quote);
      try {
        const d = await requestBooking(ctx.db, ctx.householdId, input.candidateId);
        return { draftId: d.id, needsApproval: true };
      } catch (e) {
        if (e instanceof BookingError || e instanceof PolicyError) throw new ToolRefusal(e.message);
        throw e;
      }
    },
  },
  message_office: {
    description: "Draft a custom message to an office on this search (e.g. a question Dana wants asked). Always shown to Dana for approval first.",
    schema: z.object({ candidateId: z.string().uuid(), body: z.string().min(1).max(2000) }),
    run: async (ctx, input: { candidateId: string; body: string }) => {
      const [c] = await ctx.db
        .select({ c: candidates, name: providers.name })
        .from(candidates)
        .innerJoin(providers, eq(providers.id, candidates.providerId))
        .where(and(eq(candidates.id, input.candidateId), eq(candidates.householdId, ctx.householdId)));
      if (!c) throw new ToolRefusal('no such office on this search');
      try {
        const d = await createDraft(ctx.db, ctx.householdId, {
          caseId: c.c.caseId,
          candidateId: c.c.id,
          kind: 'share_info',
          recipientProviderId: c.c.providerId,
          recipientLabel: c.name,
          body: input.body,
          declared: [],
          authoredBy: 'model',
          now: await simNow(ctx.db, ctx.householdId),
        });
        return { draftId: d.id, needsApproval: true };
      } catch (e) {
        if (e instanceof PolicyError) throw new ToolRefusal(e.message);
        throw e;
      }
    },
  },
  set_disclosure: {
    description:
      "Let florence mention a specific thing (currently only Leo's autism) in general questions to offices without asking each time — only when Dana explicitly says so. Can also turn it off.",
    schema: z.object({ field: z.enum(['dx:autism']), allow: z.boolean(), quote: quoteField }),
    run: async (ctx, input: { field: string; allow: boolean; quote: string }) => {
      requireQuote(ctx, input.quote);
      const scope = `disclose:${input.field}`;
      if (input.allow) {
        await ctx.db.insert(consentGrants).values({ householdId: ctx.householdId, scope });
      } else {
        await ctx.db
          .update(consentGrants)
          .set({ revokedAt: new Date() })
          .where(and(eq(consentGrants.householdId, ctx.householdId), eq(consentGrants.scope, scope), isNull(consentGrants.revokedAt)));
      }
      await ctx.db.insert(eventLog).values({ householdId: ctx.householdId, type: 'consent_changed', data: { scope, allow: input.allow } });
      return { ok: true };
    },
  },
  set_search_preferences: {
    description: 'Change the search radius (miles) or note a preference Dana stated.',
    schema: z.object({ maxDistanceMi: z.number().min(1).max(100).optional(), note: z.string().max(300).optional(), quote: quoteField }),
    run: async (ctx, input: { maxDistanceMi?: number; note?: string; quote: string }) => {
      requireQuote(ctx, input.quote);
      const [cs] = await ctx.db.select().from(careCases).where(eq(careCases.householdId, ctx.householdId));
      const prefs = { ...(cs.preferences as object), ...(input.maxDistanceMi ? { maxDistanceMi: input.maxDistanceMi } : {}), ...(input.note ? { note: input.note } : {}) };
      await ctx.db.update(careCases).set({ preferences: prefs, version: cs.version + 1 }).where(eq(careCases.id, cs.id));
      return { ok: true, preferences: prefs };
    },
  },
  pause_search: {
    description: 'Pause or resume all outreach (e.g. Dana is overwhelmed or asks to stop). Paused = no new messages to offices.',
    schema: z.object({ paused: z.boolean() }),
    run: async (ctx, input: { paused: boolean }) => {
      await ctx.db
        .update(careCases)
        .set({ status: input.paused ? 'paused' : 'active' })
        .where(and(eq(careCases.householdId, ctx.householdId), inArray(careCases.status, input.paused ? ['active'] : ['paused'])));
      return { ok: true };
    },
  },
  draft_out_of_network_request: {
    description:
      "Draft a single-case-agreement request to Dana's plan, using the log of offices contacted, so an out-of-network specialist can see Leo at in-network cost. Dana approves before it goes.",
    schema: z.object({ quote: quoteField }),
    run: async (ctx, input: { quote: string }) => {
      requireQuote(ctx, input.quote);
      const [cs] = await ctx.db.select().from(careCases).where(eq(careCases.householdId, ctx.householdId));
      const r = await getRecord(ctx.db, ctx.householdId);
      const msg = await maybeDraftSca(ctx.db, ctx.householdId, cs.id, r, await simNow(ctx.db, ctx.householdId), true);
      await postMissingAsks(ctx.db, ctx.householdId);
      return msg ? { drafted: true } : { drafted: false, reason: 'one already exists' };
    },
  },
};

const READ_ONLY = new Set(['get_status', 'get_ledger', 'get_record']);

export const toolSpecs: Anthropic.Tool[] = Object.entries(TOOLS).map(([name, t]) => ({
  name,
  description: t.description,
  input_schema: z.toJSONSchema(t.schema) as Anthropic.Tool.InputSchema,
}));

/** Every model tool call goes through here: unknown tool → error, invalid input → error, policy refusals → error text. */
export async function executeTool(ctx: ToolContext, name: string, input: unknown): Promise<{ ok: boolean; content: string }> {
  const def = TOOLS[name];
  if (!def) return { ok: false, content: `unknown tool ${name}` };
  const parsed = def.schema.strict().safeParse(input);
  if (!parsed.success) return { ok: false, content: `invalid input: ${parsed.error.issues.map((i) => i.message).join('; ')}` };
  try {
    const out = await def.run(ctx, parsed.data as never);
    if (!READ_ONLY.has(name)) ctx.acted = true;
    return { ok: true, content: JSON.stringify(out ?? { ok: true }) };
  } catch (e) {
    if (e instanceof ToolRefusal || e instanceof PolicyError) {
      await ctx.db.insert(eventLog).values({ householdId: ctx.householdId, type: 'tool_refused', data: { name, reason: e.message } });
      return { ok: false, content: `refused: ${e.message}` };
    }
    throw e;
  }
}
