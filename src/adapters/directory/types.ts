export interface ProviderLead {
  source: string;
  externalId: string;
  name: string;
  specialty: string;
  address: string;
  city: string;
  distanceMi: number;
  channelAddress: string;
  listedClaims: Record<string, unknown>;
  inNetwork: boolean;
  retrievedAt: Date;
}

export interface ProviderDirectory {
  search(q: {
    householdId: string;
    specialty: string;
    radiusMi: number;
    includeOutOfNetwork?: boolean;
  }): Promise<ProviderLead[]>;
}
