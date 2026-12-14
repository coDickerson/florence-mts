import { describe, expect, it } from 'vitest';
import { isMinted, mintToken } from '@/server/session-token';

describe('session tokens', () => {
  it('accepts tokens the server minted', async () => {
    expect(await isMinted(await mintToken())).toBe(true);
  });
  it('rejects attacker-chosen or tampered tokens', async () => {
    const t = await mintToken();
    expect(await isMinted('A'.repeat(43))).toBe(false);
    expect(await isMinted(`${'A'.repeat(43)}.${t.split('.')[1]}`)).toBe(false);
    expect(await isMinted(`${t}x`)).toBe(false);
    expect(await isMinted(`${t}.extra`)).toBe(false);
  });
});
