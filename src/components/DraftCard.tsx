'use client';
import { useState } from 'react';
import type { DraftView } from '@/lib/api-types';
import type { QueueItem } from '@/lib/offlineQueue';

export function DraftCard({
  draft,
  queued,
  notice,
  onApprove,
  onReject,
  onEdit,
  onRetry,
}: {
  draft: DraftView;
  queued?: QueueItem;
  notice?: string;
  onApprove: () => void;
  onReject: () => void;
  onEdit: (body: string) => void;
  onRetry: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(draft.body);
  const busy = queued?.status === 'sending';
  const failed = queued?.status === 'failed';
  const locked = !!queued;

  return (
    <section aria-labelledby={`d-${draft.id}`} className="rounded-2xl border border-line bg-surface p-4">
      <h3 id={`d-${draft.id}`} className="text-[1.0625rem] font-semibold">
        Needs your approval
      </h3>
      <p className="mt-1 text-[0.9375rem] text-muted">
        To: <span className="text-ink">{draft.recipientName}</span>
      </p>

      {editing ? (
        <div className="mt-2">
          <label htmlFor={`e-${draft.id}`} className="sr-only">
            edit message to {draft.recipientName}
          </label>
          <textarea
            id={`e-${draft.id}`}
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={5}
            className="w-full rounded-xl border border-line bg-canvas p-3 text-[1rem] leading-relaxed"
          />
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-primary"
              disabled={locked || !text.trim() || text === draft.body}
              onClick={() => {
                onEdit(text.trim());
                setEditing(false);
              }}
            >
              Save
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setText(draft.body);
                setEditing(false);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <>
          <blockquote className="mt-2 whitespace-pre-wrap rounded-xl bg-canvas p-3 text-[1rem] leading-relaxed">{draft.body}</blockquote>
          <p className="mt-2 text-[0.9375rem]">
            <span className="text-muted">Shares: </span>
            {draft.disclosed.length ? draft.disclosed.join(', ') : 'no info about Leo'}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className="btn btn-primary" disabled={locked} onClick={onApprove}>
              Approve
            </button>
            <button
              type="button"
              className="btn"
              disabled={locked}
              onClick={() => {
                setText(draft.body);
                setEditing(true);
              }}
            >
              Edit
            </button>
            <button type="button" className="btn" disabled={locked} onClick={onReject}>
              Don&apos;t send
            </button>
          </div>
        </>
      )}

      <div aria-live="polite">
        {busy && <p className="mt-2 text-[0.875rem] text-muted">working on it…</p>}
        {failed && (
          <p className="mt-2 text-[0.875rem] text-bad">
            {queued.error ? `${queued.error}. ` : ''}that didn&apos;t go through.{' '}
            <button type="button" className="btn" onClick={onRetry}>
              Try again
            </button>
          </p>
        )}
        {notice && <p className="mt-2 text-[0.9375rem] text-warn">{notice}</p>}
      </div>
    </section>
  );
}
