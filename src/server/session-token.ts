/**
 * Session tokens are `<random>.<hmac>`: the server only adopts tokens it minted itself,
 * so a planted cookie with an attacker-chosen value is never accepted (no session fixation).
 * Web Crypto so it runs in the proxy and in route handlers alike.
 */
const enc = new TextEncoder();
const b64url = (buf: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function secret(): string {
  const s = process.env.SESSION_SECRET;
  if (s && s.length >= 32) return s;
  if (process.env.NODE_ENV === 'production') throw new Error('SESSION_SECRET must be set (32+ chars)');
  return 'dev-only-session-secret-not-for-production-use';
}

async function sign(id: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret()), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(id)));
}

export async function mintToken(): Promise<string> {
  const id = b64url(crypto.getRandomValues(new Uint8Array(32)));
  return `${id}.${await sign(id)}`;
}

/** Constant-time check that we minted this token. */
export async function isMinted(token: string): Promise<boolean> {
  const [id, mac, extra] = token.split('.');
  if (!id || !mac || extra !== undefined || !/^[A-Za-z0-9_-]{43}$/.test(id)) return false;
  const want = await sign(id);
  if (want.length !== mac.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ mac.charCodeAt(i);
  return diff === 0;
}
