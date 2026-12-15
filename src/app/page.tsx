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
import type { DraftView, MsgView, QuickAction } from '@/lib/api-types';
import { api } from '@/lib/client';
import { Thread } from '@/components/Thread';
import { Composer } from '@/components/Composer';
import { CaseSheet } from '@/components/CaseSheet';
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
  const [sheet, setSheet] = useState<'case' | 'ledger' | 'demo' | null>(null);
  const [notices, setNotices] = useState<Record<string, string>>({});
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
  const clearNotice = (id: string) =>
    setNotices((n) => {
      const next = { ...n };
      delete next[id];
      return next;
    });

  return (
    <div className="mx-auto flex h-dvh w-full max-w-[30rem] flex-col bg-canvas sm:border-x sm:border-line">
      <header className="sticky top-0 z-10 grid grid-cols-[1fr_auto_1fr] items-center border-b border-line bg-bar px-1 pb-1.5 pt-2 backdrop-blur-xl">
        <button type="button" className="ios-link justify-self-start" onClick={() => setSheet('case')}>
          <span aria-hidden="true">‹ </span>Search
        </button>
        <div className="flex flex-col items-center">
          <span className="avatar" aria-hidden="true">
            f
          </span>
          <h1 className="mt-1 text-[0.75rem] font-normal text-ink">
            florence<span aria-hidden="true" className="text-muted"> ›</span>
          </h1>
        </div>
        <button type="button" className="ios-link justify-self-end" onClick={() => setSheet('ledger')}>
          Sent<span className="sr-only"> in your name</span>
        </button>
        {sync.reconnecting && (
          <div role="status" className="col-span-3 mt-1 text-center">
            <StatusPill tone="warn">Reconnecting…</StatusPill>
          </div>
        )}
      </header>

      <main className="flex min-h-0 flex-1 flex-col">
        <Thread
          now={sync.simNow ?? new Date().toISOString()}
          messages={sync.messages}
          pending={pending}
          drafts={sync.drafts}
          queue={items}
          notices={notices}
          busy={sync.busy}
          announcement={sync.announcement}
          usedQuick={usedQuick}
          onQuick={onQuick}
          onRetry={retry}
          onApprove={(d: DraftView) => {
            clearNotice(d.id);
            enqueueAction({ op: 'approve', draftId: d.id, version: d.version, bodyHash: d.bodyHash });
          }}
          onReject={(d: DraftView) => {
            clearNotice(d.id);
            enqueueAction({ op: 'reject', draftId: d.id });
          }}
          booked={sync.candidates.filter((c) => c.state === 'booked')}
          onUndo={async (d: DraftView) => {
            clearNotice(d.id);
            try {
              const r = await api.undo(d.id);
              setNotices((n) => ({ ...n, [d.id]: r.ok ? 'Undone. Nothing was sent.' : (r.message ?? 'Too late, that already went out.') }));
            } catch {
              setNotices((n) => ({ ...n, [d.id]: "Couldn't reach florence to undo. Check the Sent list in a moment." }));
            }
            refresh();
          }}
          onEdit={(d: DraftView, body: string) => {
            clearNotice(d.id);
            enqueueAction({ op: 'edit', draftId: d.id, version: d.version, body });
          }}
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
