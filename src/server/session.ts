import { createHash } from 'node:crypto';
import { and, eq, gte, sql } from 'drizzle-orm';
import { cookies, headers } from 'next/headers';
import { isMinted, mintToken } from './session-token';
import type { Db } from '@/db/client';
import { households } from '@/db/schema';
import { seedHousehold } from '@/db/seed';

const COOKIE = 'fl_session';
const MAX_NEW_PER_IP_PER_HOUR = 20;
const hash = (t: string) => createHash('sha256').update(t).digest('hex');

export class TooManySandboxes extends Error {}

async function clientIp() {
  const h = await headers();
  return (h.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown';
}

async function createSandbox(db: Db, minted?: string): Promise<string> {
  const token = minted ?? (await mintToken());
  const ip = await clientIp();
  const since = new Date(Date.now() - 3600_000);
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(households)
    .where(and(eq(households.createdIp, ip), gte(households.createdAt, since)));
  if (n >= MAX_NEW_PER_IP_PER_HOUR) throw new TooManySandboxes();
  let id: string;
  try {
    id = await seedHousehold(db, { sessionTokenHash: hash(token) });
  } catch (e) {
    // Two first requests raced on the same token: the unique hash means only one sandbox exists. Use it.
    const [h] = await db.select({ id: households.id }).from(households).where(eq(households.sessionTokenHash, hash(token)));
    if (!h) throw e;
    return h.id;
  }
  await db.update(households).set({ createdIp: ip }).where(eq(households.id, id));
  (await cookies()).set(COOKIE, token, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 60 * 60 * 24 * 7 });
  return id;
}

/** The household for this browser. Unknown/missing cookie → a fresh seeded sandbox. Never trusts client-sent ids. */
export async function getHousehold(db: Db): Promise<string> {
  const token = (await cookies()).get(COOKIE)?.value;
  if (token) {
    const [h] = await db.select({ id: households.id }).from(households).where(eq(households.sessionTokenHash, hash(token)));
    if (h) return h.id;
    // Adopt only tokens this server signed (set by the proxy on page load); anything else gets a fresh one.
    if (await isMinted(token)) return createSandbox(db, token);
  }
  return createSandbox(db);
}

/** Demo reset: a brand-new sandbox; the old one is simply abandoned (its audit log stays append-only). */
export async function resetHousehold(db: Db): Promise<string> {
  return createSandbox(db);
}
