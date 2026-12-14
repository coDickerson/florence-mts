import type { ProviderDirectory, ProviderLead } from './types';

interface NppesResult {
  number: string | number;
  basic?: { first_name?: string; last_name?: string; organization_name?: string };
  addresses?: { address_purpose?: string; address_1?: string; city?: string; state?: string; postal_code?: string; telephone_number?: string }[];
  taxonomies?: { desc?: string; primary?: boolean }[];
}

export function mapNppesResult(r: NppesResult, retrievedAt = new Date()): ProviderLead {
  const b = r.basic ?? {};
  const name = b.organization_name ?? [b.first_name, b.last_name].filter(Boolean).join(' ');
  const loc = r.addresses?.find((a) => a.address_purpose === 'LOCATION') ?? r.addresses?.[0];
  const tax = r.taxonomies?.find((t) => t.primary) ?? r.taxonomies?.[0];
  return {
    source: 'nppes',
    externalId: String(r.number), // NPI
    name,
    specialty: tax?.desc ?? '',
    address: [loc?.address_1, loc?.city, loc?.state, loc?.postal_code].filter(Boolean).join(', '),
    city: loc?.city ?? '',
    // Geocoding the address against the household is future work; NaN = unknown.
    distanceMi: NaN,
    channelAddress: loc?.telephone_number ? `tel:${loc.telephone_number}` : '',
    // NPPES carries no insurance or accepting-new-patients data, so there is nothing to list.
    listedClaims: {},
    inNetwork: false, // unknown
    retrievedAt,
  };
}

/** Real-registry directory. Not wired into the app; network is only touched when search() is called. */
export class NppesDirectory implements ProviderDirectory {
  constructor(
    private fetchImpl: typeof fetch = fetch,
    private where: { city: string; state: string } = { city: 'Oakland', state: 'CA' },
  ) {}

  async search(q: { specialty: string }): Promise<ProviderLead[]> {
    const params = new URLSearchParams({
      version: '2.1',
      taxonomy_description: q.specialty,
      city: this.where.city,
      state: this.where.state,
      limit: '50',
    });
    const res = await this.fetchImpl(`https://npiregistry.cms.hhs.gov/api/?${params}`);
    if (!res.ok) throw new Error(`NPPES request failed: ${res.status}`);
    const json = (await res.json()) as { results?: NppesResult[] };
    const now = new Date();
    return (json.results ?? []).map((r) => mapNppesResult(r, now));
  }
}
