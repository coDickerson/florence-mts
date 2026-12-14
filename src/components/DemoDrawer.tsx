'use client';
import { useState } from 'react';
import { api } from '@/lib/client';
import type { CandidateView } from '@/lib/api-types';
import { Sheet } from './Sheet';

function Controls({ candidates, onReset, onChanged }: { candidates: CandidateView[]; onReset: () => void; onChanged: () => void }) {
  const [provider, setProvider] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [confirming, setConfirming] = useState(false);
  const chosen = provider || candidates[0]?.providerId || '';

  async function run(label: string, fn: () => Promise<unknown>, after?: () => void) {
    if (busy) return;
    setBusy(true);
    setNote('');
    try {
      await fn();
      setNote(label);
      after?.();
      onChanged();
    } catch (e) {
      setNote(e instanceof Error ? e.message : 'that failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <section aria-labelledby="ff">
        <h3 id="ff" className="font-semibold">fast-forward the clock</h3>
        <div className="mt-2 flex flex-wrap gap-2">
          {[1, 24, 48].map((h) => (
            <button key={h} type="button" className="btn" disabled={busy} onClick={() => run(`moved ahead ${h}h`, () => api.fastForward(h))}>
              +{h}h
            </button>
          ))}
        </div>
      </section>

      <section aria-labelledby="oc">
        <h3 id="oc" className="font-semibold">office console</h3>
        <label htmlFor="prov" className="mt-2 block text-[0.9375rem]">office</label>
        <select
          id="prov"
          value={chosen}
          onChange={(e) => setProvider(e.target.value)}
          className="min-h-[2.75rem] w-full rounded-xl border border-line bg-canvas px-3"
        >
          {candidates.length === 0 && <option value="">no offices yet</option>}
          {candidates.map((c) => (
            <option key={c.providerId} value={c.providerId}>
              {c.name}
            </option>
          ))}
        </select>
        <label htmlFor="reply" className="mt-2 block text-[0.9375rem]">what the office says</label>
        <textarea
          id="reply"
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="w-full rounded-xl border border-line bg-canvas p-3"
        />
        <button
          type="button"
          className="btn btn-primary mt-2"
          disabled={busy || !chosen || !text.trim()}
          onClick={() => run('sent as office', () => api.office(chosen, text.trim()), () => setText(''))}
        >
          Send as office
        </button>
      </section>

      <section aria-labelledby="rs">
        <h3 id="rs" className="font-semibold">reset</h3>
        {confirming ? (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span>are you sure?</span>
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy}
              onClick={() =>
                run('reset done', () => api.reset(), () => {
                  setConfirming(false);
                  onReset();
                })
              }
            >
              yes, reset
            </button>
            <button type="button" className="btn" onClick={() => setConfirming(false)}>
              No, keep going
            </button>
          </div>
        ) : (
          <button type="button" className="btn btn-danger mt-2" onClick={() => setConfirming(true)}>
            Reset everything
          </button>
        )}
      </section>

      <p role="status" className="min-h-[1.5rem] text-[0.9375rem] text-muted">
        {note}
      </p>
    </div>
  );
}

export function DemoDrawer({
  open,
  onClose,
  candidates,
  onReset,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  candidates: CandidateView[];
  onReset: () => void;
  onChanged: () => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="demo controls — not part of florence" dashed>
      <Controls candidates={candidates} onReset={onReset} onChanged={onChanged} />
    </Sheet>
  );
}
