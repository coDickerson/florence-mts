'use client';
import { useLayoutEffect, useRef } from 'react';
import type { DraftView, MsgView, QuickAction } from '@/lib/api-types';
import type { QueueItem } from '@/lib/offlineQueue';
import { MessageBubble } from './MessageBubble';
import { DraftCard } from './DraftCard';
import { StatusPill } from './StatusPill';

export function Thread({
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
}: {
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
      className="flex-1 overflow-y-auto px-3 py-3"
      onScroll={(e) => {
        const el = e.currentTarget;
        nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
      }}
    >
      <div aria-live="polite" className="sr-only">
        {announcement}
      </div>
      <ol className="flex flex-col gap-2" aria-label="conversation with florence">
        {visible.map((m) => (
          <MessageBubble key={m.seq} author={m.author === 'dana' ? 'dana' : 'florence'} body={m.body} />
        ))}
        {pending.map((p) => (
          <MessageBubble
            key={p.id}
            author="dana"
            body={p.body}
            status={p.status}
            error={p.error}
            onRetry={() => onRetry(p.id)}
          />
        ))}
      </ol>

      {last?.author === 'florence' && last.quickReplies?.length && !usedQuick.has(last.seq) && (
        <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="quick replies">
          {last.quickReplies.map((q) => (
            <button key={q.label} type="button" className="btn" onClick={() => onQuick(last, q.action, q.label)}>
              {q.label}
            </button>
          ))}
        </div>
      )}

      {pendingDrafts.length > 0 && (
        <div className="mt-3 flex flex-col gap-3">
          {pendingDrafts.map((d) => {
            const q = queue.find((i) => i.kind === 'action' && i.draftId === d.id);
            return (
              <DraftCard
                key={`${d.id}-${d.version}`}
                draft={d}
                queued={q}
                notice={notices[d.id]}
                onApprove={() => onApprove(d)}
                onReject={() => onReject(d)}
                onEdit={(b) => onEdit(d, b)}
                onRetry={() => q && onRetry(q.id)}
              />
            );
          })}
        </div>
      )}

      {busy && (
        <div className="mt-3" role="status">
          <StatusPill>florence is working…</StatusPill>
        </div>
      )}
    </div>
  );
}
