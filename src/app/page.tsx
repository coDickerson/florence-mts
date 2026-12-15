'use client';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useSync } from '@/lib/useSync';
import {
  clearQueue,
  dropSent,
  enqueueAction,
  enqueueMessage,
  flush,
  queue,
  resume,
  retry,
  type QueueItem,
} from '@/lib/offlineQueue';
import type { MsgView, QuickAction } from '@/lib/api-types';
import { api } from '@/lib/client';
import { Thread } from '@/components/Thread';
import { Composer } from '@/components/Composer';
import { CaseSheet } from '@/components/CaseSheet';
import { Sheet } from '@/components/Sheet';
import { LedgerSheet } from '@/components/LedgerSheet';
import { DemoDrawer } from '@/components/DemoDrawer';
import { StatusPill } from '@/components/StatusPill';

function subscribeOnline(cb: () => void) {
  window.addEventListener('online', cb);
  window.addEventListener('offline', cb);
  return () => {
    window.removeEventListener('online', cb);
    window.removeEventListener('offline', cb);
  };
}

export default function Home() {
  const sync = useSync();
  const items = useSyncExternalStore(queue.subscribe, queue.getSnapshot, queue.getServerSnapshot);
  const online = useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );
  const [sheet, setSheet] = useState<'contact' | 'case' | 'ledger' | 'demo' | null>(null);
  const [, setNotices] = useState<Record<string, string>>({});
  const [usedQuick, setUsedQuick] = useState<Set<number>>(new Set());
  const { refresh, messages } = sync;

  // Retry anything persisted from a previous visit, and whenever we come back online.
  useEffect(() => {
    void flush();
    const onOnline = () => resume();
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, []);

  useEffect(() => {
    return queue.onActionResult((draftId, message) => {
      setNotices((n) => {
        const next = { ...n };
        if (message) next[draftId] = message;
        else delete next[draftId];
        return next;
      });
      refresh();
    });
  }, [refresh]);

  // Server has the message now; stop showing the local copy.
  useEffect(() => {
    const seen = new Set(messages.map((m) => m.clientMsgId).filter((x): x is string => !!x));
    if (seen.size) dropSent(seen);
  }, [messages]);

  const send = useCallback((text: string) => {
    enqueueMessage(text);
  }, []);

  const seenIds = new Set(messages.map((m) => m.clientMsgId));
  const pending = items.filter(
    (i): i is Extract<QueueItem, { kind: 'message' }> => i.kind === 'message' && !seenIds.has(i.id),
  );

  const onQuick = (m: MsgView, a: QuickAction) => {
    setUsedQuick((s) => new Set(s).add(m.seq));
    if (a.type === 'reply') enqueueMessage(a.text);
    else enqueueAction({ op: 'reject', draftId: a.draftId });
  };
  return (
    <div className="mx-auto flex h-dvh w-full max-w-[30rem] flex-col bg-canvas sm:border-x sm:border-line">
      <header className="sticky top-0 z-10 grid grid-cols-[1fr_auto_1fr] items-center border-b border-line bg-bar px-1 pb-1.5 pt-2 backdrop-blur-xl">
        <span aria-hidden="true" className="ios-link justify-self-start text-[1.5rem] leading-none">
          ‹
        </span>
        {/* Like iMessage: tap the contact to see their details. */}
        <button type="button" className="flex flex-col items-center" onClick={() => setSheet('contact')} aria-label="florence: search status and what was sent">
          <span className="avatar" aria-hidden="true">
            f
          </span>
          <h1 className="mt-1 text-[0.75rem] font-normal text-ink">
            florence<span aria-hidden="true" className="text-muted"> ›</span>
          </h1>
        </button>
        <span />
        {sync.reconnecting && (
          <div role="status" className="col-span-3 mt-1 text-center">
            <StatusPill tone="warn">Reconnecting…</StatusPill>
          </div>
        )}
      </header>

      <main className="flex min-h-0 flex-1 flex-col">
        <Thread
          now={sync.simNow ?? ""}
          messages={sync.messages}
          pending={pending}
          drafts={sync.drafts}
          busy={sync.busy}
          announcement={sync.announcement}
          usedQuick={usedQuick}
          onQuick={onQuick}
          onRetry={retry}
        />
      </main>

      <footer className="bg-canvas px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-1.5">
        {!online && (
          <p role="status" className="mb-2 text-[0.875rem] text-warn">
            Offline. Your messages will send when you&apos;re back.
          </p>
        )}
        <Composer onSend={send} onTyping={() => api.typing()} />
        <p className="mt-1 text-center">
          <button type="button" className="min-h-[2.75rem] px-3 text-[0.75rem] text-muted underline" onClick={() => setSheet('demo')}>
            demo controls
          </button>
        </p>
      </footer>

      <Sheet open={sheet === 'contact'} onClose={() => setSheet(null)} title="florence">
        <div className="flex flex-col items-center pb-4">
          <span className="avatar !h-16 !w-16 !text-[1.75rem]" aria-hidden="true">
            f
          </span>
          <p className="mt-2 text-[0.9375rem] text-muted">Finding Leo a neurologist</p>
        </div>
        <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line">
          <li>
            <button type="button" className="flex min-h-[2.75rem] w-full items-center justify-between px-4 py-3 text-left" onClick={() => setSheet('case')}>
              Search status<span aria-hidden="true" className="text-muted">›</span>
            </button>
          </li>
          <li>
            <button type="button" className="flex min-h-[2.75rem] w-full items-center justify-between px-4 py-3 text-left" onClick={() => setSheet('ledger')}>
              Sent in your name<span aria-hidden="true" className="text-muted">›</span>
            </button>
          </li>
        </ul>
      </Sheet>
      <CaseSheet open={sheet === 'case'} onClose={() => setSheet(null)} candidates={sync.candidates} messages={sync.messages} />
      <LedgerSheet open={sheet === 'ledger'} onClose={() => setSheet(null)} />
      <DemoDrawer
        open={sheet === 'demo'}
        onClose={() => setSheet(null)}
        candidates={sync.candidates}
        onChanged={refresh}
        onReset={() => {
          clearQueue();
          setNotices({});
          setUsedQuick(new Set());
          sync.reset();
        }}
      />
    </div>
  );
}
