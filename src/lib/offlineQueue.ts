import { api, ApiError } from './client';
import type { ActionRes } from './api-types';

// Outgoing messages and draft actions. Persisted to localStorage so a refresh
// doesn't lose them. Retries reuse the same id (clientMsgId / exact version+hash).

export type QueueItem =
  | {
      kind: 'message';
      id: string; // the clientMsgId
      body: string;
      createdAt: string;
      status: 'sending' | 'sent' | 'failed';
      error?: string;
      permanent?: boolean;
    }
  | {
      kind: 'action';
      id: string;
      op: 'approve' | 'reject' | 'edit';
      draftId: string;
      version?: number;
      bodyHash?: string;
      body?: string;
      status: 'sending' | 'failed';
      error?: string;
      permanent?: boolean;
    };

const KEY = 'florence.queue.v1';
const EMPTY: QueueItem[] = [];
let items: QueueItem[] | null = null;
const listeners = new Set<() => void>();
const resultListeners = new Set<(draftId: string, message: string | null) => void>();
const inflight = new Set<string>();
let flushing = false;

function load(): QueueItem[] {
  if (items) return items;
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '[]') as QueueItem[];
    items = Array.isArray(raw) ? raw : [];
  } catch {
    items = [];
  }
  return items;
}

function commit(next: QueueItem[]) {
  items = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* storage full or blocked: keep in memory */
  }
  listeners.forEach((l) => l());
}

function patch(id: string, p: Partial<QueueItem>) {
  commit(load().map((i) => (i.id === id ? ({ ...i, ...p } as QueueItem) : i)));
}

const isOnline = () => typeof navigator === 'undefined' || navigator.onLine;

export const queue = {
  subscribe(cb: () => void) {
    listeners.add(cb);
    return () => {
      listeners.delete(cb);
    };
  },
  getSnapshot: (): QueueItem[] => load(),
  getServerSnapshot: (): QueueItem[] => EMPTY,
  /** Called when a queued action finishes; message is set when the server said ok=false. */
  onActionResult(cb: (draftId: string, message: string | null) => void) {
    resultListeners.add(cb);
    return () => {
      resultListeners.delete(cb);
    };
  },
};

export function enqueueMessage(body: string): string {
  const id = crypto.randomUUID();
  commit([...load(), { kind: 'message', id, body, createdAt: new Date().toISOString(), status: 'sending' }]);
  void flush();
  return id;
}

export function enqueueAction(a: {
  op: 'approve' | 'reject' | 'edit';
  draftId: string;
  version?: number;
  bodyHash?: string;
  body?: string;
}) {
  // One queued action per draft: double-taps never make two requests.
  if (load().some((i) => i.kind === 'action' && i.draftId === a.draftId)) return;
  commit([...load(), { kind: 'action', id: crypto.randomUUID(), status: 'sending', ...a }]);
  void flush();
}

export function retry(id: string) {
  patch(id, { status: 'sending', error: undefined });
  void flush();
}

/** Coming back online: retry everything that wasn't rejected for good. */
export function resume() {
  commit(load().map((i) => (i.status === 'failed' && !i.permanent ? { ...i, status: 'sending' as const } : i)));
  void flush();
}

export function dropSent(seenClientMsgIds: Set<string>) {
  const cur = load();
  const next = cur.filter((i) => !(i.kind === 'message' && i.status === 'sent' && seenClientMsgIds.has(i.id)));
  if (next.length !== cur.length) commit(next);
}

export function clearQueue() {
  commit([]);
}

async function runItem(it: QueueItem): Promise<ActionRes | { ok: true }> {
  if (it.kind === 'message') {
    await api.postMessage({ clientMsgId: it.id, body: it.body });
    return { ok: true };
  }
  if (it.op === 'approve') return api.approve(it.draftId, it.version ?? 0, it.bodyHash ?? '');
  if (it.op === 'reject') return api.reject(it.draftId);
  return api.edit(it.draftId, it.version ?? 0, it.body ?? '');
}

export async function flush(): Promise<void> {
  if (flushing) return;
  flushing = true;
  try {
    for (;;) {
      if (!isOnline()) return; // stay 'sending'; the online event resumes
      const it = load().find((i) => i.status === 'sending' && !inflight.has(i.id));
      if (!it) return;
      inflight.add(it.id);
      try {
        const res = await runItem(it);
        if (it.kind === 'message') {
          patch(it.id, { status: 'sent' });
        } else {
          commit(load().filter((i) => i.id !== it.id));
          const message = res.ok ? null : res.message;
          resultListeners.forEach((l) => l(it.draftId, message));
        }
      } catch (e) {
        const err = e instanceof ApiError ? e : new ApiError('could not send', 0, true);
        patch(it.id, { status: 'failed', error: err.message, permanent: !err.transient });
      } finally {
        inflight.delete(it.id);
      }
    }
  } finally {
    flushing = false;
  }
}
