import { connection, NextResponse } from 'next/server';
import type { z } from 'zod';
import { getDb, type Db } from '@/db/client';
import { ClaudeLLM, type LLM } from '@/agent/llm';
import { getHousehold, TooManySandboxes } from './session';

let llm: LLM | undefined;
export const getLLM = () => (llm ??= new ClaudeLLM());

export const err = (status: number, error: string, message: string) => NextResponse.json({ error, message }, { status });

/** Every route: resolve the household from the cookie (never from the client), parse input strictly, no stack traces out. */
export async function route<T>(
  req: Request,
  schema: z.ZodType<T> | null,
  fn: (ctx: { db: Db; h: string; input: T }) => Promise<Response>,
): Promise<Response> {
  await connection(); // always request-time (outside try so Next can handle its prerender signal)
  try {
    const db = await getDb();
    const h = await getHousehold(db);
    let input = undefined as T;
    if (schema) {
      const raw = await req.json().catch(() => undefined);
      const parsed = schema.safeParse(raw);
      if (!parsed.success) return err(400, 'bad_request', "that didn't come through right. try again?");
      input = parsed.data;
    }
    return await fn({ db, h, input });
  } catch (e) {
    if (e instanceof TooManySandboxes) return err(429, 'slow_down', 'too many new sessions from here. try again in a bit.');
    console.error('route error', e instanceof Error ? e.message : 'unknown');
    return err(500, 'server_error', 'something went wrong on my end. your message is safe; try again in a moment.');
  }
}
