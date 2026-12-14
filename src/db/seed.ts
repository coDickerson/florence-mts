import type { Db } from './client';
import {
  careCases,
  children,
  consentGrants,
  guardians,
  households,
  memoryFacts,
  messages,
  providers,
} from './schema';
import { PERSONAS } from '@/adapters/office/personas';

export const SEED = {
  guardian: { name: 'Dana Reyes', phone: '(510) 555-0142', email: 'dana.reyes@example.com' },
  child: { name: 'Leo', dob: '2019-03-14' },
  facts: [
    { subject: 'child', key: 'diagnosis', value: ['epilepsy', 'autism'], sourceRef: 'seed:discharge-summary-2024-11' },
    { subject: 'child', key: 'meds', value: ['levetiracetam'], sourceRef: 'seed:pharmacy-list-2026-10' },
    { subject: 'child', key: 'plan', value: { name: 'Golden Bay Health Plan (Medi-Cal)', memberId: 'GBH-4417-0923' }, sourceRef: 'seed:insurance-card-photo' },
    { subject: 'household', key: 'address', value: { street: '418 Grand Ave', city: 'Oakland', zip: '94610' }, sourceRef: 'seed:onboarding' },
    { subject: 'child', key: 'pcp', value: 'Dr. Ana Ruiz, Grand Lake Pediatrics', sourceRef: 'seed:onboarding' },
    { subject: 'child', key: 'notes', value: 'hates long waiting rooms; does best with morning appointments', sourceRef: 'seed:dana-text-2026-11-02' },
  ],
  need: {
    specialty: 'Pediatric Neurology',
    visitType: 'ongoing',
    summary: "Leo's pediatric neurologist retired; he needs a new one for ongoing epilepsy management.",
  },
  mustHaves: ['base.accepting_new', 'base.takes_plan', 'base.sees_age', 'base.ongoing_care'],
  preferences: { maxDistanceMi: 15 },
} as const;

/** Creates a fresh sandbox household (Dana, Leo, record, open case, providers, standing grant). */
export async function seedHousehold(db: Db, opts: { sessionTokenHash: string }): Promise<string> {
  return db.transaction(async (tx) => {
    const [h] = await tx.insert(households).values({ sessionTokenHash: opts.sessionTokenHash }).returning();
    await tx.insert(guardians).values({ householdId: h.id, ...SEED.guardian });
    const [c] = await tx.insert(children).values({ householdId: h.id, ...SEED.child }).returning();
    await tx.insert(memoryFacts).values(
      SEED.facts.map((f) => ({
        householdId: h.id,
        subject: f.subject,
        key: f.key,
        value: f.value,
        sourceType: 'seed',
        sourceRef: f.sourceRef,
      })),
    );
    await tx.insert(consentGrants).values({ householdId: h.id, scope: 'standing_inquiries' });
    await tx.insert(careCases).values({
      householdId: h.id,
      childId: c.id,
      need: SEED.need,
      mustHaves: [...SEED.mustHaves],
      preferences: SEED.preferences,
    });
    await tx.insert(providers).values(
      PERSONAS.map((p) => ({
        householdId: h.id,
        directorySource: 'synthetic',
        externalId: p.id,
        name: `${p.name}, ${p.practice}`,
        specialty: p.specialty,
        address: p.address,
        city: p.city,
        distanceMi: p.distanceMi,
        channelAddress: `sim://${p.id}`,
        personaId: p.id,
        listedClaims: p.listed,
        inNetwork: p.inNetwork,
      })),
    );
    await tx.insert(messages).values({
      householdId: h.id,
      thread: 'parent',
      direction: 'out',
      author: 'florence',
      body: "hi dana. i'm on finding leo a new neurologist since dr. chen retired. i'll check which offices can actually see him and only bother you when something needs your ok. you can ask me \"where are we?\" anytime.",
      meta: {
        kind: 'welcome',
        quickReplies: ['where are we?', 'what do you know about leo?', 'what have you sent?'].map((t) => ({
          label: t,
          action: { type: 'reply', text: t },
        })),
      },
    });
    return h.id;
  });
}
