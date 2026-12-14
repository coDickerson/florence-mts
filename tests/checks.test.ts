import { describe, it, expect } from 'vitest';
import { selectChecks, ALL_CHECKS, checkById } from '../src/domain/checks';
import type { HouseholdRecord } from '../src/domain/types';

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

const ids = (cs: { id: string }[]) => cs.map((c) => c.id);

describe('check packs', () => {
  it('epilepsy+autism record selects base+epilepsy+autism', () => {
    const got = ids(selectChecks(record()));
    expect(got.filter((i) => i.startsWith('base.'))).toHaveLength(6);
    expect(got.filter((i) => i.startsWith('epilepsy.'))).toHaveLength(3);
    expect(got.filter((i) => i.startsWith('autism.'))).toHaveLength(3);
  });

  it('epilepsy-only record omits autism pack', () => {
    const got = ids(selectChecks(record({ diagnoses: ['epilepsy'] })));
    expect(got.some((i) => i.startsWith('autism.'))).toBe(false);
    expect(got.some((i) => i.startsWith('epilepsy.'))).toBe(true);
  });

  it('uses the exact ids and importance', () => {
    expect(ids(ALL_CHECKS).sort()).toEqual(
      [
        'base.accepting_new', 'base.takes_plan', 'base.sees_age', 'base.ongoing_care', 'base.referral_required',
        'base.earliest_slot', 'epilepsy.eeg_sedation', 'epilepsy.seizure_plan', 'epilepsy.after_hours',
        'autism.sensory_friendly', 'autism.longer_first_visit', 'autism.nonverbal_experience',
      ].sort(),
    );
    for (const c of ALL_CHECKS) {
      const must = ['base.accepting_new', 'base.takes_plan', 'base.sees_age', 'base.ongoing_care'].includes(c.id);
      expect(c.importance).toBe(must ? 'must' : 'preferred');
    }
  });

  it('checkById finds and misses', () => {
    expect(checkById('base.takes_plan')?.id).toBe('base.takes_plan');
    expect(checkById('nope')).toBeUndefined();
  });

  it('answer schemas', () => {
    expect(checkById('base.accepting_new')!.answer.safeParse(true).success).toBe(true);
    expect(checkById('base.accepting_new')!.answer.safeParse('yes').success).toBe(false);
    const slot = checkById('base.earliest_slot')!.answer;
    expect(slot.safeParse({ days: 21, waitlistWeeks: null }).success).toBe(true);
    expect(slot.safeParse({ days: 'x', waitlistWeeks: null }).success).toBe(false);
  });

  it('asks never contain child name', () => {
    const r = record();
    for (const c of ALL_CHECKS) {
      expect(c.ask).not.toMatch(new RegExp(`\\b${r.child.name}\\b`, 'i'));
      expect(c.ask.length).toBeGreaterThan(10);
      expect(c.label.length).toBeGreaterThan(2);
    }
  });

  it('autism checks declare dx:autism', () => {
    for (const c of ALL_CHECKS.filter((c) => c.pack === 'autism')) {
      expect(c.disclosure).toContain('dx:autism');
    }
  });

  it('base asks only declare need/age/plan_name', () => {
    for (const c of ALL_CHECKS.filter((c) => c.pack === 'base')) {
      for (const d of c.disclosure) expect(['need', 'age', 'plan_name']).toContain(d);
    }
  });
});
