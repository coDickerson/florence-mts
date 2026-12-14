import { NextResponse, type NextRequest } from 'next/server';
import { mintToken } from '@/server/session-token';

export const SESSION_COOKIE = 'fl_session';

/**
 * Mint the session cookie on the page load, before the app makes any API calls,
 * so parallel first requests can't each create their own sandbox.
 */
export async function proxy(request: NextRequest) {
  if (request.cookies.has(SESSION_COOKIE)) return NextResponse.next();
  const token = await mintToken();
  const res = NextResponse.next();
  res.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 7,
  });
  return res;
}

export const config = { matcher: ['/'] };
