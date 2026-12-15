'use client';
import { useEffect, useState } from 'react';
import type { DraftView } from '@/lib/api-types';

/** "Sending to Dr. X in 24s · Undo": the 30-second take-back after approving. */
export function UndoBar({ draft, onUndo, notice }: { draft: DraftView; onUndo: () => void; notice?: string }) {
  const until = draft.undoUntil ? new Date(draft.undoUntil).getTime() : 0;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const left = Math.max(0, Math.ceil((until - now) / 1000));
  if (!left && !notice) return null;
  return (
    <div role="status" className="flex items-center justify-between gap-3 rounded-2xl border border-line bg-surface px-4 py-2">
      <p className="text-[0.9375rem]">
        {notice ?? (
          <>
            Sending to <span className="font-medium">{draft.recipientName.split(',')[0]}</span> in {left}s
          </>
        )}
      </p>
      {!notice && (
        <button type="button" className="ios-link font-semibold" onClick={onUndo}>
          Undo
        </button>
      )}
    </div>
  );
}
