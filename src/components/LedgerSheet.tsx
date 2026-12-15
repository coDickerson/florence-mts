'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/client';
import type { LedgerEntryView } from '@/lib/api-types';
import { fmtTime } from '@/lib/format';
import { Sheet } from './Sheet';

function Body() {
  const [entries, setEntries] = useState<LedgerEntryView[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .ledger()
      .then((r) => alive && setEntries(r.entries))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, []);

  if (failed) return <p className="text-bad">couldn&apos;t load this just now. close it and try again in a moment.</p>;
  if (!entries) return <p className="text-muted">loading…</p>;
  if (entries.length === 0) return <p className="text-muted">nothing has been sent in your name yet.</p>;
  return (
    <ul className="flex flex-col gap-3">
      {entries.map((e) => (
        <li key={e.id} className="rounded-2xl border border-line p-3">
          <p className="text-[0.875rem] text-muted">
            {fmtTime(e.sentAt)} &middot; to {e.recipientName}
          </p>
          <blockquote className="mt-1 whitespace-pre-wrap text-[1rem] leading-relaxed">{e.body}</blockquote>
          <p className="mt-2 text-[0.9375rem]">
            <span className="text-muted">Shared: </span>
            {e.disclosed.length ? e.disclosed.join(', ') : 'No info about Leo'}
          </p>
          <p className="text-[0.9375rem]">
            <span className="text-muted">Why it went out: </span>
            {e.basis === 'approved' ? 'You approved it' : 'General question with no info about Leo, sent automatically'}
          </p>
        </li>
      ))}
    </ul>
  );
}

export function LedgerSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Sheet open={open} onClose={onClose} title="Sent in your name">
      {open && <Body />}
    </Sheet>
  );
}
