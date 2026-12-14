import { and, asc, eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { providers } from '@/db/schema';
import type { ProviderDirectory, ProviderLead } from './types';

/** Specialties that are adjacent to a query; only surfaced when out-of-network options are wanted. */
const RELATED: Record<string, string[]> = { neurology: ['epileptology'] };

export class SyntheticDirectory implements ProviderDirectory {
  constructor(private db: Db) {}

  async search(q: {
    householdId: string;
    specialty: string;
    radiusMi: number;
    includeOutOfNetwork?: boolean;
  }): Promise<ProviderLead[]> {
    const rows = await this.db
      .select()
      .from(providers)
      .where(and(eq(providers.householdId, q.householdId), eq(providers.directorySource, 'synthetic')))
      .orderBy(asc(providers.distanceMi));
    const want = q.specialty.toLowerCase();
    const related = Object.entries(RELATED)
      .filter(([k]) => want.includes(k))
      .flatMap(([, v]) => v);
    return rows
      .filter((r) => {
        const s = r.specialty.toLowerCase();
        const match = s.includes(want) || (q.includeOutOfNetwork && related.some((x) => s.includes(x)));
        return match && r.distanceMi <= q.radiusMi && (r.inNetwork || q.includeOutOfNetwork);
      })
      .map((r) => ({
        source: r.directorySource,
        externalId: r.externalId,
        name: r.name,
        specialty: r.specialty,
        address: r.address,
        city: r.city,
        distanceMi: r.distanceMi,
        channelAddress: r.channelAddress,
        listedClaims: r.listedClaims as Record<string, unknown>,
        inNetwork: r.inNetwork,
        retrievedAt: r.retrievedAt,
      }));
  }
}
