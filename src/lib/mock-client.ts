import type { Api } from './client';
import type { CandidateView, DraftView, LedgerEntryView, MsgView } from './api-types';

// In-memory fake of the backend, used when NEXT_PUBLIC_MOCK=1.

interface State {
  seq: number;
  now: number;
  messages: MsgView[];
  drafts: DraftView[];
  candidates: CandidateView[];
  ledger: LedgerEntryView[];
  busy: boolean;
  replies: number;
  clientIds: Set<string>;
}

const DRAFT_BODY =
  "Hi, I'm Dana, calling about my son Leo (age 7). Is Dr. Okafor accepting new pediatric neurology patients, and what is the soonest opening? Thank you.";

function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, '0');
}

function seedCandidates(): CandidateView[] {
  return [
    {
      id: 'c1',
      providerId: 'p1',
      name: 'Dr. Amara Okafor',
      distanceMi: 4.2,
      state: 'not contacted yet',
      checks: [
        { id: 'k1', label: 'taking new patients', importance: 'must', status: 'unknown' },
        { id: 'k2', label: 'takes Leo’s insurance', importance: 'must', status: 'claimed', value: 'listed: BlueCross PPO' },
        {
          id: 'k3',
          label: 'treats childhood epilepsy',
          importance: 'preferred',
          status: 'confirmed',
          quote: 'Yes, about half of Dr. Okafor’s patients are kids with seizure disorders.',
          checkedAt: '2026-12-13T16:20:00.000Z',
        },
      ],
    },
    {
      id: 'c2',
      providerId: 'p2',
      name: 'Dr. Ben Hallström',
      distanceMi: 7.8,
      state: 'office said no',
      checks: [
        {
          id: 'k4',
          label: 'appointment within 8 weeks',
          importance: 'must',
          status: 'refuted',
          quote: 'The next new-patient opening is in late March.',
          checkedAt: '2026-12-13T17:05:00.000Z',
        },
      ],
    },
    {
      id: 'c3',
      providerId: 'p3',
      name: 'Dr. Priya Nair',
      distanceMi: 11,
      state: 'not contacted yet',
      checks: [
        { id: 'k5', label: 'taking new patients', importance: 'must', status: 'conflicting', value: 'website says yes, directory says no' },
        { id: 'k6', label: 'experience with autism', importance: 'preferred', status: 'unknown' },
      ],
    },
  ];
}

function add(s: State, m: Omit<MsgView, 'seq' | 'id' | 'createdAt' | 'simAt' | 'thread'> & { thread?: MsgView['thread'] }): MsgView {
  const msg: MsgView = {
    thread: 'parent',
    ...m,
    seq: ++s.seq,
    id: `m${s.seq}`,
    createdAt: new Date(s.now).toISOString(),
    simAt: new Date(s.now).toISOString(),
  };
  s.messages.push(msg);
  return msg;
}

function fresh(): State {
  const s: State = {
    seq: 0,
    now: Date.parse('2026-12-14T05:04:00.000Z'),
    messages: [],
    drafts: [],
    candidates: seedCandidates(),
    ledger: [],
    busy: false,
    replies: 0,
    clientIds: new Set(),
  };
  add(s, {
    author: 'florence',
    body: 'hi dana. tell me what you need and i’ll start looking. i won’t send anything in your name without your ok.',
    quickReplies: [{ label: 'find Leo a neurologist', action: { type: 'reply', text: 'Please find Leo a pediatric neurologist' } }],
  });
  return s;
}

let S = fresh();
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const STALE = { ok: false as const, reason: 'stale', message: 'That draft changed — here’s the latest.' };

function florenceReply() {
  S.busy = false;
  S.replies++;
  if (S.replies === 1) {
    add(S, {
      author: 'florence',
      body: 'i found three pediatric neurologists near you. Dr. Okafor looks best so far. i’d like to ask her office if they’re taking new patients. here’s what i’d send. nothing goes out until you say ok.',
    });
    S.drafts.push({
      id: 'd1',
      version: 1,
      bodyHash: hash(DRAFT_BODY),
      kind: 'availability_question',
      recipientName: 'Dr. Okafor’s office',
      body: DRAFT_BODY,
      disclosed: ['Leo’s first name', 'his age'],
      tier: 'explicit',
      status: 'pending',
      expiresAt: null,
    });
  } else {
    add(S, {
      author: 'florence',
      body: 'got it. i’m keeping an eye on things and i’ll tell you when an office answers.',
      quickReplies: [{ label: 'where are we?', action: { type: 'reply', text: 'where are we?' } }],
    });
  }
}

export const mockApi: Api = {
  async postMessage({ clientMsgId, body }) {
    await wait();
    if (!S.clientIds.has(clientMsgId)) {
      S.clientIds.add(clientMsgId);
      const m = add(S, { author: 'dana', body, clientMsgId });
      S.busy = true;
      setTimeout(florenceReply, 1500);
      return { seq: m.seq };
    }
    return { seq: S.messages.find((m) => m.clientMsgId === clientMsgId)?.seq ?? S.seq };
  },
  async sync(after) {
    await wait(150);
    return {
      messages: clone(S.messages.filter((m) => m.seq > after)),
      drafts: clone(S.drafts),
      candidates: clone(S.candidates),
      lastSeq: S.seq,
      simNow: new Date(S.now).toISOString(),
      busy: S.busy,
    };
  },
  async approve(id, version, bodyHash) {
    await wait();
    const d = S.drafts.find((x) => x.id === id);
    if (!d || d.status !== 'pending') return { ok: false, reason: 'not_pending', message: 'That one was already handled.' };
    if (d.version !== version || d.bodyHash !== bodyHash) return STALE;
    d.status = 'sent';
    S.ledger.push({ id: `l${S.ledger.length + 1}`, sentAt: new Date(S.now).toISOString(), recipientName: d.recipientName, body: d.body, disclosed: d.disclosed, basis: 'approved' });
    S.candidates[0].state = 'waiting on office';
    add(S, { author: 'florence', body: 'sent. i’ll tell you as soon as they answer.' });
    return { ok: true };
  },
  async reject(id) {
    await wait();
    const d = S.drafts.find((x) => x.id === id);
    if (!d || d.status !== 'pending') return { ok: false, reason: 'not_pending', message: 'That one was already handled.' };
    d.status = 'rejected';
    add(S, { author: 'florence', body: 'ok, i won’t send it. tell me what you’d like instead.' });
    return { ok: true };
  },
  async edit(id, version, body) {
    await wait();
    const d = S.drafts.find((x) => x.id === id);
    if (!d || d.status !== 'pending') return { ok: false, reason: 'not_pending', message: 'That one was already handled.' };
    if (d.version !== version) return STALE;
    d.body = body;
    d.version++;
    d.bodyHash = hash(body);
    return { ok: true };
  },
  async fastForward(hours) {
    await wait();
    S.now += hours * 3600_000;
    return { ok: true };
  },
  async reset() {
    await wait();
    S = fresh();
    return { ok: true };
  },
  async office(providerId, body) {
    await wait();
    const c = S.candidates.find((x) => x.providerId === providerId);
    if (c) {
      add(S, { thread: 'office', providerName: c.name, author: 'office', body });
      const k = c.checks.find((x) => x.status === 'unknown' || x.status === 'claimed');
      if (k) {
        k.status = 'confirmed';
        k.quote = body;
        k.checkedAt = new Date(S.now).toISOString();
      }
      c.state = 'office replied';
      add(S, { author: 'florence', body: `${c.name}’s office answered. i updated what i know. want the details?` });
    }
    return { ok: true };
  },
  async ledger() {
    await wait();
    return { entries: clone(S.ledger) };
  },
  typing() {},
  async undo() {
    await wait();
    return { ok: true as const };
  },
};

