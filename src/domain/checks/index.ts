import type { Check, HouseholdRecord } from '../types';
import { baseChecks } from './base';
import { epilepsyChecks } from './epilepsy';
import { autismChecks } from './autism';

export const ALL_CHECKS: Check[] = [...baseChecks, ...epilepsyChecks, ...autismChecks];

export function selectChecks(r: HouseholdRecord): Check[] {
  return ALL_CHECKS.filter((c) => c.appliesWhen(r));
}

export function checkById(id: string): Check | undefined {
  return ALL_CHECKS.find((c) => c.id === id);
}
