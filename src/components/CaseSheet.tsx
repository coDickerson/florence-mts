'use client';
import { useState } from 'react';
import type { CandidateView, CheckView, MsgView } from '@/lib/api-types';
import { fmtTime, plainState } from '@/lib/format';
import { Sheet } from './Sheet';

const BADGE: Record<CheckView['status'], { text: string; cls: string }> = {
  confirmed: { text: '✓ confirmed by office', cls: 'text-ok' },
  refuted: { text: '✗ office said no', cls: 'text-bad' },
  claimed: { text: 'listed, not verified', cls: 'text-warn' },
  unknown: { text: 'not checked yet', cls: 'text-muted' },
  conflicting: { text: 'sources disagree', cls: 'text-warn' },
};

function Check({ c }: { c: CheckView }) {
  const [open, setOpen] = useState(false);
  const b = BADGE[c.status];
  const hasEvidence = (c.status === 'confirmed' || c.status === 'refuted') && !!c.quote;
  const head = (
    <>
      <span className="block text-[1rem]">
        {c.label}
        {c.importance === 'must' && <span className="text-muted"> (must have)</span>}
      </span>
      <span className={`block text-[0.9375rem] font-medium ${b.cls}`}>{b.text}</span>
      {c.value && <span className="block text-[0.875rem] text-muted">{c.value}</span>}
    </>
  );
  return (
    <li className="border-t border-line py-2 first:border-t-0">
      {hasEvidence ? (
        <>
          <button type="button" className="w-full min-h-[2.75rem] text-left" aria-expanded={open} onClick={() => setOpen(!open)}>
            {head}
            <span className="block text-[0.8125rem] text-muted underline">{open ? 'hide what they said' : 'see what they said'}</span>
          </button>
          {open && (
            <blockquote className="mt-1 rounded-xl bg-canvas p-3 text-[0.9375rem]">
              &ldquo;{c.quote}&rdquo;
              {c.checkedAt && <span className="mt-1 block text-[0.8125rem] text-muted">checked {fmtTime(c.checkedAt)}</span>}
            </blockquote>
          )}
        </>
      ) : (
        <div className="min-h-[2.75rem]">{head}</div>
      )}
    </li>
  );
}

export function CaseSheet({
  open,
  onClose,
  candidates,
  messages,
}: {
  open: boolean;
  onClose: () => void;
  candidates: CandidateView[];
  messages: MsgView[];
}) {
  return (
    <Sheet open={open} onClose={onClose} title="search status">
      {candidates.length === 0 ? (
        <p className="text-muted">nothing yet. ask florence to start looking and the doctors will show up here.</p>
      ) : (
        <ul className="flex flex-col gap-4">
          {candidates.map((c) => {
            const office = messages.filter((m) => m.thread === 'office' && m.providerName === c.name);
            return (
              <li key={c.id} className="rounded-2xl border border-line p-3">
                <h3 className="text-[1.0625rem] font-semibold">{c.name}</h3>
                <p className="text-[0.9375rem] text-muted">
                  {c.distanceMi} miles away &middot; {plainState(c.state)}
                </p>
                <ul className="mt-2">
                  {c.checks.map((k) => (
                    <Check key={k.id} c={k} />
                  ))}
                </ul>
                {office.length > 0 && (
                  <details className="mt-2">
                    <summary className="min-h-[2.75rem] cursor-pointer py-2 text-[0.9375rem]">messages with this office ({office.length})</summary>
                    <ul className="flex flex-col gap-2">
                      {office.map((m) => (
                        <li key={m.seq} className="rounded-xl bg-canvas p-2 text-[0.9375rem]">
                          {m.body}
                          <span className="block text-[0.8125rem] text-muted">{fmtTime(m.createdAt)}</span>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Sheet>
  );
}
