import type {
  ActionRes,
  ErrorRes,
  LedgerRes,
  PostMessageReq,
  PostMessageRes,
  SyncRes,
} from './api-types';
import { mockApi } from './mock-client';

/** Thrown for any failed call. `transient` = worth retrying later (network, 5xx, 429). */
export class ApiError extends Error {
  status: number;
  transient: boolean;
  constructor(message: string, status: number, transient: boolean) {
    super(message);
    this.status = status;
    this.transient = transient;
  }
}

export interface Api {
  postMessage(req: PostMessageReq): Promise<PostMessageRes>;
  sync(after: number): Promise<SyncRes>;
  approve(draftId: string, version: number, bodyHash: string): Promise<ActionRes>;
  reject(draftId: string): Promise<ActionRes>;
  edit(draftId: string, version: number, body: string): Promise<ActionRes>;
  fastForward(hours: number): Promise<{ ok: true }>;
  reset(): Promise<{ ok: true }>;
  office(providerId: string, body: string): Promise<{ ok: true }>;
  ledger(): Promise<LedgerRes>;
  undo(id: string): Promise<ActionRes>;
  /** Best-effort "Dana is typing" ping; never throws. */
  typing(): void;
}

async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
    });
  } catch {
    throw new ApiError("can't reach florence right now", 0, true);
  }
  if (!res.ok) {
    let message = 'something went wrong';
    try {
      const j = (await res.json()) as Partial<ErrorRes>;
      if (j.message) message = j.message;
    } catch {
      /* keep default */
    }
    throw new ApiError(message, res.status, res.status >= 500 || res.status === 429 || res.status === 408);
  }
  try {
    return (await res.json()) as T;
  } catch {
    throw new ApiError('unexpected reply from florence', res.status, true);
  }
}

const enc = encodeURIComponent;

const realApi: Api = {
  postMessage: (req) => call('POST', '/api/messages', req),
  sync: (after) => call('GET', `/api/sync?after=${after}`),
  approve: (id, version, bodyHash) => call('POST', `/api/drafts/${enc(id)}/approve`, { version, bodyHash }),
  reject: (id) => call('POST', `/api/drafts/${enc(id)}/reject`, {}),
  undo: (id) => call('POST', `/api/drafts/${enc(id)}/cancel`, {}),
  edit: (id, version, body) => call('POST', `/api/drafts/${enc(id)}/edit`, { version, body }),
  fastForward: (hours) => call('POST', '/api/demo/fast-forward', { hours }),
  reset: () => call('POST', '/api/demo/reset', {}),
  office: (providerId, body) => call('POST', `/api/office/${enc(providerId)}`, { body }),
  ledger: () => call('GET', '/api/ledger'),
  typing: () => {
    void fetch('/api/typing', { method: 'POST', keepalive: true }).catch(() => {});
  },
};

export const api: Api = process.env.NEXT_PUBLIC_MOCK === '1' ? mockApi : realApi;
