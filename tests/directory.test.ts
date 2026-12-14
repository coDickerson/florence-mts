import { describe, expect, it } from 'vitest';
import { NppesDirectory, mapNppesResult } from '@/adapters/directory/nppes';
import { SyntheticDirectory } from '@/adapters/directory/synthetic';
import { seedHousehold } from '@/db/seed';
import { makeTestDb } from './helpers/testDb';

const fixture = {
  results: [
    {
      number: 1234567890,
      basic: { first_name: 'ADA', last_name: 'LOVELACE' },
      addresses: [
        { address_purpose: 'MAILING', address_1: 'PO BOX 1', city: 'OAKLAND', state: 'CA' },
        { address_purpose: 'LOCATION', address_1: '1 MAIN ST', city: 'OAKLAND', state: 'CA', postal_code: '94610', telephone_number: '510-555-0100' },
      ],
      taxonomies: [
        { desc: 'Pediatrics', primary: false },
        { desc: 'Child Neurology', primary: true },
      ],
    },
    { number: 9876543210, basic: { organization_name: 'BAY CLINIC' }, addresses: [], taxonomies: [] },
  ],
};

describe('directory', () => {
  it('nppes mapping', async () => {
    const calls: string[] = [];
    const f = (async (url: string) => {
      calls.push(url);
      return { ok: true, json: async () => fixture };
    }) as unknown as typeof fetch;
    const leads = await new NppesDirectory(f).search({ specialty: 'Child Neurology' });
    expect(calls[0]).toContain('version=2.1');
    expect(calls[0]).toContain('limit=50');
    expect(leads).toHaveLength(2);
    expect(leads[0]).toMatchObject({
      source: 'nppes',
      externalId: '1234567890',
      name: 'ADA LOVELACE',
      specialty: 'Child Neurology',
      address: '1 MAIN ST, OAKLAND, CA, 94610',
      city: 'OAKLAND',
      listedClaims: {},
      inNetwork: false,
    });
    expect(leads[0].distanceMi).toBeNaN();
    expect(mapNppesResult(fixture.results[1]).name).toBe('BAY CLINIC');
  });

  it('synthetic directory excludes out-of-network by default', async () => {
    const db = await makeTestDb();
    const h = await seedHousehold(db, { sessionTokenHash: 'x' });
    const dir = new SyntheticDirectory(db);
    const base = await dir.search({ householdId: h, specialty: 'pediatric neurology', radiusMi: 50 });
    expect(base.length).toBeGreaterThan(0);
    expect(base.every((l) => l.inNetwork)).toBe(true);
    expect(base.map((l) => l.distanceMi)).toEqual([...base.map((l) => l.distanceMi)].sort((a, b) => a - b));
    const all = await dir.search({ householdId: h, specialty: 'Pediatric Neurology', radiusMi: 50, includeOutOfNetwork: true });
    expect(all.some((l) => l.specialty === 'Pediatric Epileptology')).toBe(true);
    const near = await dir.search({ householdId: h, specialty: 'Pediatric Neurology', radiusMi: 3 });
    expect(near.every((l) => l.distanceMi <= 3)).toBe(true);
  });
});
