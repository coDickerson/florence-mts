import { describe, it, expect } from 'vitest';
import { computeTier } from '../src/domain/consent';
import type { DisclosureField, DraftKind, HouseholdRecord } from '../src/domain/types';

const record = (over: Partial<HouseholdRecord> = {}): HouseholdRecord => ({
  householdId: 'h1',
  guardian: { id: 'g1', name: 'Dana Reyes', phone: '(510) 555-0142', email: 'dana.reyes@example.com' },
  child: { id: 'c1', name: 'Leo', dob: '2019-03-14', ageYears: 7 },
  diagnoses: ['epilepsy', 'autism'],
  meds: ['levetiracetam'],
  plan: { name: 'Golden Bay Health Plan (Medi-Cal)', memberId: 'GBH-4417-0923' },
  city: 'Oakland',
  address: '418 Grand Ave',
  zip: '94610',
  grants: ['standing_inquiries'],
  ...over,
});

const tier = (
  body: string,
  o: { kind?: DraftKind; recipientAllowed?: boolean; declared?: DisclosureField[]; record?: HouseholdRecord } = {},
) =>
  computeTier({
    body,
    kind: o.kind ?? 'inquiry',
    recipientAllowed: o.recipientAllowed ?? true,
    declared: o.declared ?? [],
    record: o.record ?? record(),
  });

describe('computeTier', () => {
  it('generic inquiry with age+plan+city is standing', () => {
    const r = tier(
      'Hi, I am helping a family in Oakland. Do you see a 7 year old for pediatric neurology and take Golden Bay Health Plan (Medi-Cal)?',
      { declared: ['need', 'age', 'plan_name', 'city'] },
    );
    expect(r.tier).toBe('standing');
    expect(r.reasons).toEqual([]);
    expect(r.detected.sort()).toEqual(['age', 'city', 'need', 'plan_name']);
  });

  it('body containing "Leo" -> explicit', () => {
    const r = tier('Is there room for leo?');
    expect(r.tier).toBe('explicit');
    expect(r.detected).toContain('child_name');
    expect(r.reasons.join(' ')).toMatch(/name/);
  });

  it('name inside another word fails closed (escalates) by design', () => {
    // Accepted false positive: costs Dana one extra approval, never leaks.
    expect(tier('We offer Leonine care and a pleasant lobby').tier).toBe('explicit');
  });

  it('body containing member id (any case, spaces/dashes stripped) -> explicit', () => {
    expect(tier('ID gbh-4417-0923').detected).toContain('member_id');
    expect(tier('ID GBH44170923').tier).toBe('explicit');
  });

  it('member id with spaces detected', () => {
    const r = tier('member GBH 4417 0923 please');
    expect(r.detected).toContain('member_id');
    expect(r.tier).toBe('explicit');
  });

  it('DOB in 3 formats -> explicit', () => {
    for (const b of ['born 2019-03-14', 'born 3/14/2019', 'born 03/14/2019', 'born March 14, 2019', 'born Mar 14 2019']) {
      const r = tier(b);
      expect(r.tier, b).toBe('explicit');
      expect(r.detected, b).toContain('dob');
    }
  });

  it('address, zip, guardian contact -> explicit', () => {
    expect(tier('we live at 418 Grand Ave').detected).toContain('address');
    expect(tier('zip 94610').detected).toContain('address');
    expect(tier('call 510-555-0142').detected).toContain('guardian_contact');
    expect(tier('mail dana.reyes@example.com').detected).toContain('guardian_contact');
    expect(tier('this is Dana Reyes').detected).toContain('guardian_contact');
  });

  it('meds -> explicit', () => {
    const r = tier('currently on Levetiracetam');
    expect(r.detected).toContain('meds');
    expect(r.tier).toBe('explicit');
  });

  it('"autistic"/"autism"/"ASD" -> explicit unless grants has disclose:dx:autism', () => {
    for (const w of ['autism', 'autistic', 'ASD']) {
      const r = tier(`child is ${w}`);
      expect(r.tier, w).toBe('explicit');
      expect(r.detected, w).toContain('dx:autism');
    }
  });

  it('disclose grant lets autism through standing', () => {
    const r = tier('Do you have sensory-friendly rooms for autistic kids?', {
      record: record({ grants: ['standing_inquiries', 'disclose:dx:autism'] }),
    });
    expect(r.tier).toBe('standing');
    expect(r.detected).toContain('dx:autism');
  });

  it('declared fields count even if not in body', () => {
    const r = tier('Do you offer sensory-friendly rooms?', { declared: ['dx:autism'] });
    expect(r.tier).toBe('explicit');
  });

  it('kind book -> explicit', () => {
    for (const kind of ['share_info', 'book', 'cancel', 'sca', 'intake'] as DraftKind[]) {
      expect(tier('Please hold the slot.', { kind }).tier).toBe('explicit');
    }
    expect(tier('Any news?', { kind: 'followup' }).tier).toBe('standing');
  });

  it('recipientAllowed false -> forbidden', () => {
    expect(tier('hello', { recipientAllowed: false }).tier).toBe('forbidden');
    expect(tier('hello', { recipientAllowed: false, kind: 'book' }).tier).toBe('forbidden');
  });

  it('no standing_inquiries grant -> explicit', () => {
    expect(tier('Do you take new patients?', { record: record({ grants: [] }) }).tier).toBe('explicit');
  });

  describe('fail-closed evasions', () => {
    const tier = (body: string) =>
      computeTier({ body, kind: 'inquiry', recipientAllowed: true, declared: [], record: record() }).tier;
    it('spaced-out name escalates', () => expect(tier('patient is L e o, age 7')).toBe('explicit'));
    it('other date order escalates', () => expect(tier('born 14.03.2019')).toBe('explicit'));
    it('long digit run escalates', () => expect(tier('id 4417 0923 thanks')).toBe('explicit'));
    it('age and plan stay standing', () =>
      expect(tier('do you see 7 year olds with epilepsy on Golden Bay Health Plan (Medi-Cal) in Oakland?')).toBe('standing'));
  });
});
