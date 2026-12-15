/**
 * HTTP contract between the chat UI and the server. Both sides import from here.
 *
 * POST /api/messages            body: PostMessageReq           → 202 PostMessageRes
 * GET  /api/sync?after=<seq>                                   → 200 SyncRes
 * POST /api/drafts/:id/approve  body: { version, bodyHash }    → 200 ActionRes
 * POST /api/drafts/:id/reject   body: {}                       → 200 ActionRes
 * POST /api/drafts/:id/edit     body: { version, body }        → 200 ActionRes
 * POST /api/demo/fast-forward   body: { hours: 1..72 }         → 200 { ok: true }
 * POST /api/demo/reset          body: {}                       → 200 { ok: true }
 * POST /api/office/:providerId  body: { body }  (grader plays an office) → 200 { ok: true }
 * GET  /api/ledger                                             → 200 LedgerRes
 *
 * Errors: non-2xx with ErrorRes. 413 = too long, 429 = slow down. `message` is safe to show Dana.
 */

export interface PostMessageReq {
  clientMsgId: string; // uuid generated on the device; retries reuse it
  body: string; // ≤ 4000 chars
}
export interface PostMessageRes {
  seq: number;
}

/**
 * Quick replies never approve anything: approval only happens on a DraftCard that shows the exact text,
 * recipient and what it shares (approve is bound to that card's version + bodyHash).
 */
export type QuickAction =
  | { type: 'reject'; draftId: string }
  | { type: 'reply'; text: string };

export interface MsgView {
  seq: number;
  id: string;
  clientMsgId?: string;
  thread: 'parent' | 'office';
  providerName?: string;
  author: 'dana' | 'florence' | 'office';
  body: string;
  createdAt: string; // ISO
  /** When it happened on the case clock (moves with the 60× demo speed and skip-ahead). */
  simAt: string;
  quickReplies?: { label: string; action: QuickAction }[];
}

export interface DraftView {
  id: string;
  version: number;
  bodyHash: string;
  kind: string;
  recipientName: string;
  body: string;
  disclosed: string[]; // human labels, e.g. "Leo's name", "his date of birth"
  tier: 'standing' | 'explicit' | 'forbidden';
  status: 'pending' | 'approved' | 'rejected' | 'superseded' | 'expired' | 'sent' | 'cancelled';
  expiresAt: string | null;
  /** Approved but held for undo until this real time (ISO); null once it can't be undone. */
  undoUntil?: string | null;
}

export interface CheckView {
  id: string;
  label: string;
  importance: 'must' | 'preferred';
  status: 'unknown' | 'claimed' | 'confirmed' | 'refuted' | 'conflicting';
  value?: string;
  quote?: string; // verbatim office words backing a confirmed/refuted status
  checkedAt?: string;
}

export interface CandidateView {
  id: string;
  providerId: string;
  name: string;
  distanceMi: number;
  state: string;
  /** The time the office offered (their words), if any. */
  slot?: string | null;
  checks: CheckView[];
}

export interface SyncRes {
  messages: MsgView[]; // seq > after, ascending
  drafts: DraftView[]; // all non-terminal + recently terminal
  candidates: CandidateView[];
  lastSeq: number;
  simNow: string; // ISO, household simulated clock
  busy: boolean; // florence is working on a reply
}

export type ActionRes = { ok: true } | { ok: false; reason: string; message: string };

export interface LedgerEntryView {
  id: string;
  sentAt: string;
  recipientName: string;
  body: string;
  disclosed: string[];
  basis: 'standing' | 'approved';
}
export interface LedgerRes {
  entries: LedgerEntryView[];
}

export interface ErrorRes {
  error: string;
  message: string;
}
