'use client';
import { Fragment, useLayoutEffect, useRef } from 'react';
import type { CandidateView, DraftView, MsgView, QuickAction } from '@/lib/api-types';
import type { QueueItem } from '@/lib/offlineQueue';
import { MessageBubble } from './MessageBubble';

/** iMessage-style time header: "Today 4:52 PM", "Yesterday 9:30 AM", "Tuesday 9:30 AM", "Tue, Dec 15 at 9:30 AM". */
function stamp(at: Date, now: Date): [string, string] {
  const time = at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days <= 0) return ['Today', time];
  if (days === 1) return ['Yesterday', time];
  if (days < 7) return [at.toLocaleDateString('en-US', { weekday: 'long' }), time];
  return [at.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }), `at ${time}`];
}
const GAP_MS = 60 * 60_000; // a new header after an hour of case time

export function Thread({
  now,
  messages,
  pending,
  drafts,
  queue,
  notices,
  busy,
  announcement,
  usedQuick,
  onQuick,
  onRetry,
  onApprove,
  onReject,
  onEdit,
  onUndo,
  booked = [],
}: {
  /** Case clock now (ISO), for Today / Yesterday. */
  now: string;
  messages: MsgView[];
  pending: Extract<QueueItem, { kind: 'message' }>[];
  drafts: DraftView[];
  queue: QueueItem[];
  notices: Record<string, string>;
  busy: boolean;
  announcement: string;
  usedQuick: Set<number>;
  onQuick: (msg: MsgView, a: QuickAction, label: string) => void;
  onRetry: (id: string) => void;
  onApprove: (d: DraftView) => void;
  onReject: (d: DraftView) => void;
  onEdit: (d: DraftView, body: string) => void;
  onUndo: (d: DraftView) => void;
  booked?: CandidateView[];
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  const pendingCount = pending.length;
  const lastSeq = messages.length ? messages[messages.length - 1].seq : 0;
  const pendingDrafts = drafts.filter((d) => d.status === 'pending');

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && nearBottom.current) el.scrollTop = el.scrollHeight;
  }, [lastSeq, pendingCount, pendingDrafts.length, busy]);

  const visible = messages.filter((m) => m.thread === 'parent');
  const last = visible[visible.length - 1];

  return (
    <div
      ref={scroller}
      className="flex-1 overflow-y-auto px-3 pb-3 pt-2"
      onScroll={(e) => {
        const el = e.currentTarget;
        nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
      }}
    >
      <div aria-live="polite" className="sr-only">
        {announcement}
      </div>
      <p className="mb-1 text-center text-[0.75rem] font-semibold text-muted">iMessage</p>
      <p className="mx-auto mb-3 max-w-[18rem] text-center text-[0.75rem] leading-snug text-muted">
        Demo: time runs 60× faster, so offices answer within minutes. &ldquo;Demo controls&rdquo; below can skip ahead or let you play an office.
      </p>
      <ol className="flex flex-col" aria-label="conversation with florence">
        {visible.map((m, i) => {
          const who = m.author === 'dana' ? 'dana' : 'florence';
          const next = visible[i + 1];
          const tail = !next ? !(who === 'dana' && pending.length) : (next.author === 'dana' ? 'dana' : 'florence') !== who;
          const lastDana = who === 'dana' && !pending.length && !visible.slice(i + 1).some((x) => x.author === 'dana');
          const prev = visible[i - 1];
          const at = new Date(m.simAt);
          const header = !prev || at.getTime() - new Date(prev.simAt).getTime() >= GAP_MS;
          const [d, t] = stamp(at, now ? new Date(now) : at);
          return (
            <Fragment key={m.seq}>
              {header && (
                <li aria-hidden className="mb-1 mt-3 list-none text-center text-[0.75rem] text-muted">
                  <span className="font-semibold">{d}</span> {t}
                </li>
              )}
              <MessageBubble author={who} body={m.body} tail={tail} receipt={lastDana ? (next ? 'Read' : 'Delivered') : undefined} />
            </Fragment>
          );
        })}
        {pending.map((p, i) => (
          <MessageBubble
            key={p.id}
            author="dana"
            body={p.body}
            status={p.status}
            error={p.error}
            tail={i === pending.length - 1}
            onRetry={() => onRetry(p.id)}
          />
        ))}
      </ol>

      {last?.author === 'florence' && !!last.quickReplies?.length && !usedQuick.has(last.seq) && !pending.length && (
        <div className="mt-1 flex flex-wrap justify-end gap-2" role="group" aria-label="suggested replies">
          {last.quickReplies.map((q) => (
            <button
              key={q.label}
              type="button"
              className="min-h-[2.75rem] rounded-full border border-dana px-3.5 text-[0.9375rem] text-dana"
              onClick={() => onQuick(last, q.action, q.label)}
            >
              {q.label}
            </button>
          ))}
        </div>
      )}

      {busy && (
        <div className="mt-1 pl-1" role="status">
          <span className="sr-only">florence is typing…</span>
          <span className="bubble bubble-them bubble-tail typing" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
        </div>
      )}
    </div>
  );
}
