import type { Check, HouseholdRecord } from '@/domain/types';

/**
 * Office-facing text built by code (authoredBy: 'template'). Only these can go out under standing
 * permission, and they only reveal need, age, plan name and city.
 */
export function inquiryText(r: HouseholdRecord, checks: Check[]): string {
  const qs = checks.map((c, i) => `${i + 1}. ${cap(c.ask)}`).join('\n');
  return `Hello, this is florence, an assistant helping a family find pediatric neurology care (ongoing epilepsy management) for their ${r.child.ageYears}-year-old. They are on ${r.plan.name} and live in ${r.city}. A few quick questions:
${qs}
Thank you.`;
}

export function followupText(r: HouseholdRecord): string {
  return `Hello again, this is florence following up on my earlier question about new pediatric neurology patients (${r.child.ageYears}-year-old, ${r.plan.name}). Could you let me know when you have a moment? Thank you.`;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const lastName = (full: string) => full.trim().split(/\s+/).slice(-1)[0] ?? '';

/** Explicit tier (shares identifiers): Dana sees exactly this before it goes. */
export function bookingText(r: HouseholdRecord, slot: string): string {
  return `Hello, this is florence on behalf of ${r.guardian.name}. Please book ${r.child.name} ${lastName(r.guardian.name)} (DOB ${r.child.dob}, ${r.plan.name} member ID ${r.plan.memberId}) for the new-patient appointment you offered: ${slot}. Please reply to confirm. ${r.guardian.name.split(' ')[0]} can be reached at ${r.guardian.phone}.`;
}

export function cancelText(r: HouseholdRecord, slot: string): string {
  return `Hello, this is florence on behalf of ${r.guardian.name}. Please cancel the appointment for ${r.child.name} ${lastName(r.guardian.name)} on ${slot}. Thank you.`;
}

const FIELD_TEXT: Record<string, (r: HouseholdRecord) => string> = {
  child_name: (r) => `Patient name: ${r.child.name} ${lastName(r.guardian.name)}`,
  dob: (r) => `Date of birth: ${r.child.dob}`,
  member_id: (r) => `${r.plan.name} member ID: ${r.plan.memberId}`,
  address: (r) => `Address: ${r.address}, ${r.city} ${r.zip}`,
  guardian_contact: (r) => `Parent: ${r.guardian.name}, ${r.guardian.phone}`,
};

/** Reply to an office that asked for details. Only fields we know how to state; records are never auto-attached. */
export function shareInfoText(r: HouseholdRecord, fields: string[]): { body: string; fields: string[] } {
  const usable = fields.filter((f) => FIELD_TEXT[f]);
  const lines = usable.map((f) => FIELD_TEXT[f](r));
  return {
    body: `Hello, this is florence on behalf of ${r.guardian.name}. Here are the details you asked for:\n${lines.join('\n')}\nThank you.`,
    fields: usable,
  };
}

export interface ScaLogRow {
  provider: string;
  contactedOn: string;
  outcome: string;
  quote?: string;
}

export function scaText(r: HouseholdRecord, rows: ScaLogRow[], outOfNetwork: string | null): string {
  const log = rows
    .map((x) => `- ${x.provider} (contacted ${x.contactedOn}): ${x.outcome}${x.quote ? ` — office said: "${x.quote}"` : ''}`)
    .join('\n');
  return `To ${r.plan.name} Member Services:

I am writing on behalf of ${r.guardian.name}, parent of ${r.child.name} ${lastName(r.guardian.name)} (DOB ${r.child.dob}, member ID ${r.plan.memberId}). ${r.child.name} needs ongoing pediatric neurology care for epilepsy. We contacted every in-network pediatric neurologist within reach, and none can see him in a reasonable time:

${log}

We request a single case agreement so ${r.child.name} can be seen by ${outOfNetwork ?? 'an out-of-network pediatric neurologist'} at in-network cost sharing, because the plan's network does not currently provide timely access for this need. Please reply with next steps or any forms required.

Thank you,
florence, on behalf of ${r.guardian.name} (${r.guardian.phone})`;
}
