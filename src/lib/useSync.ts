'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './client';
import type { CandidateView, DraftView, MsgView } from './api-types';

export interface SyncState {
  messages: MsgView[];
  drafts: DraftView[];
  candidates: CandidateView[];
  busy: boolean;
  simNow: string | null;
  reconnecting: boolean;
  loaded: boolean;
  announcement: string;
}

const INITIAL: SyncState = {
  messages: [],
  drafts: [],
  candidates: [],
  busy: false,
  simNow: null,
  reconnecting: false,
  loaded: false,
  announcement: '',
};

const FAST = 2000;
const SLOW = 10000;

export function useSync() {
  const [state, setState] = useState<SyncState>(INITIAL);
  const trigger = useRef<() => void>(() => {});
  const resetRef = useRef<() => void>(() => {});

  useEffect(() => {
    let alive = true;
    let lastSeq = 0;
    let fails = 0;
    let running = false;
    let again = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let gen = 0;
    let first = true;

    const schedule = () => {
      clearTimeout(timer);
      if (!alive) return;
      timer = setTimeout(run, fails >= 3 ? SLOW : FAST);
    };

    async function run() {
      if (!alive) return;
      if (running) {
        again = true;
        return;
      }
      running = true;
      clearTimeout(timer);
      const g = gen;
      try {
        let res = await api.sync(lastSeq);
        let replace = false;
        if (res.lastSeq < lastSeq) {
          res = await api.sync(0); // server was reset
          replace = true;
        }
        if (!alive || g !== gen) return;
        lastSeq = res.lastSeq;
        fails = 0;
        const wasFirst = first;
        first = false;
        setState((prev) => {
          const byseq = new Map<number, MsgView>();
          if (!replace) prev.messages.forEach((m) => byseq.set(m.seq, m));
          const fresh = res.messages.filter((m) => !byseq.has(m.seq));
          res.messages.forEach((m) => byseq.set(m.seq, m));
          const newFlorence = fresh.filter((m) => m.thread === 'parent' && m.author === 'florence');
          return {
            messages: [...byseq.values()].sort((a, b) => a.seq - b.seq),
            drafts: res.drafts,
            candidates: res.candidates,
            busy: res.busy,
            simNow: res.simNow,
            reconnecting: false,
            loaded: true,
            announcement: !wasFirst && newFlorence.length ? 'florence: ' + newFlorence.map((m) => m.body).join(' ') : prev.announcement,
          };
        });
      } catch {
        fails++;
        if (alive && g === gen) setState((p) => (p.reconnecting ? p : { ...p, reconnecting: true }));
      } finally {
        running = false;
        if (again) {
          again = false;
          void run();
        } else {
          schedule();
        }
      }
    }

    trigger.current = () => void run();
    resetRef.current = () => {
      gen++;
      lastSeq = 0;
      fails = 0;
      first = true;
      setState(INITIAL);
      void run();
    };

    const onVisible = () => {
      if (document.visibilityState === 'visible') void run();
    };
    const onNow = () => {
      fails = 0;
      void run();
    };
    window.addEventListener('focus', onNow);
    window.addEventListener('online', onNow);
    document.addEventListener('visibilitychange', onVisible);
    void run();

    return () => {
      alive = false;
      clearTimeout(timer);
      window.removeEventListener('focus', onNow);
      window.removeEventListener('online', onNow);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  const refresh = useCallback(() => trigger.current(), []);
  const reset = useCallback(() => resetRef.current(), []);
  return { ...state, refresh, reset };
}
