import {
  ALWAYS_EXPLICIT,
  STANDING_ALLOWED,
  type DisclosureField,
  type DraftKind,
  type HouseholdRecord,
  type Tier,
} from './types';

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordRe = (s: string) => new RegExp(`(?<![\\p{L}\\p{N}])${esc(s)}(?![\\p{L}\\p{N}])`, 'iu');
const alnum = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const digits = (s: string) => s.replace(/\D/g, '');
const nameTokens = (n: string) => n.split(/\s+/).filter((t) => t.length >= 2);

const MONTHS = [
  ['january', 'jan'], ['february', 'feb'], ['march', 'mar'], ['april', 'apr'], ['may'], ['june', 'jun'],
  ['july', 'jul'], ['august', 'aug'], ['september', 'sept', 'sep'], ['october', 'oct'],
  ['november', 'nov'], ['december', 'dec'],
];

function dobPatterns(dob: string): RegExp[] {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob);
  if (!m) return [wordRe(dob)];
  const [y, mo, d] = [m[1], Number(m[2]), Number(m[3])];
  const names = MONTHS[mo - 1].join('|');
  return [
    new RegExp(`(?<!\\d)${dob}(?!\\d)`),
    new RegExp(`(?<!\\d)0?${mo}/0?${d}/${y}(?!\\d)`),
    new RegExp(`(?<![a-z])(?:${names})\\.?\\s+0?${d}(?:st|nd|rd|th)?,?\\s+${y}(?!\\d)`, 'i'),
  ];
}

const REASON: Record<DisclosureField, string> = {
  need: 'mentions the care need',
  age: "mentions the child's age",
  plan_name: 'mentions the health plan',
  city: 'mentions the city',
  child_name: "mentions the child's name",
  dob: "mentions the child's date of birth",
  member_id: 'mentions the member ID',
  address: 'mentions the home address',
  guardian_contact: "mentions the parent's name or contact info",
  'dx:autism': 'mentions autism',
  meds: 'mentions medication',
  records: 'shares records',
};

function scan(body: string, r: HouseholdRecord): DisclosureField[] {
  const found: DisclosureField[] = [];
  const add = (f: DisclosureField, hit: boolean) => hit && !found.includes(f) && found.push(f);

  add('child_name', nameTokens(r.child.name).some((t) => wordRe(t).test(body)));
  add('dob', dobPatterns(r.child.dob).some((re) => re.test(body)));
  const mid = alnum(r.plan.memberId);
  add('member_id', mid.length > 0 && alnum(body).includes(mid));
  add('address', (r.address && wordRe(r.address).test(body)) || (!!r.zip && wordRe(r.zip).test(body)));
  const phone = digits(r.guardian.phone);
  add(
    'guardian_contact',
    (phone.length > 0 && digits(body).includes(phone)) ||
      (!!r.guardian.email && body.toLowerCase().includes(r.guardian.email.toLowerCase())) ||
      nameTokens(r.guardian.name).some((t) => wordRe(t).test(body)),
  );
  add('dx:autism', /(?<![\p{L}\p{N}])(autism|autistic|asd)(?![\p{L}\p{N}])/iu.test(body));
  add('meds', r.meds.some((m) => m && wordRe(m).test(body)));

  // Fail closed: literal matching can be evaded (spacing, punctuation, other date orders), so
  // anything that merely *looks* identifying escalates to Dana instead of slipping through.
  const compact = alnum(body);
  add('child_name', r.child.name.length >= 3 && compact.includes(alnum(r.child.name)));
  add('dob', /\b\d{1,4}\s*[\/.-]\s*\d{1,2}\s*[\/.-]\s*\d{2,4}\b/.test(body));
  add('dob', new RegExp(`(?:${MONTHS.flat().join('|')})\\.?\\s+\\d{1,2}\\b`, 'i').test(body));
  add('member_id', /\d[\d\s-]{4,}\d/.test(body.replace(/\b\d{1,2}(?:\s*-\s*\d{1,2})?\b/g, '')));
  add('records', /\b(?:attached|attachment|records?|chart|eeg results|mri)\b/i.test(body));
  return found;
}

export function computeTier(i: {
  body: string;
  kind: DraftKind;
  /** 'template' = text built by code from check packs. Model-written text never goes out unapproved. */
  authoredBy?: 'template' | 'model';
  recipientAllowed: boolean;
  declared: DisclosureField[];
  record: HouseholdRecord;
}): { tier: Tier; reasons: string[]; detected: DisclosureField[] } {
  const scanned = scan(i.body, i.record);
  const detected = [...new Set<DisclosureField>([...i.declared, ...scanned])];

  if (!i.recipientAllowed) {
    return { tier: 'forbidden', reasons: ['recipient is not a provider on this case'], detected };
  }

  const reasons: string[] = [];
  if ((ALWAYS_EXPLICIT as readonly DraftKind[]).includes(i.kind)) {
    reasons.push(`a ${i.kind} message always needs your approval`);
  }
  if (i.authoredBy === 'model') {
    reasons.push('written by florence, so you see it first');
  }
  if (!i.record.grants.includes('standing_inquiries')) {
    reasons.push('standing permission is off');
  }
  for (const f of detected) {
    if ((STANDING_ALLOWED as readonly DisclosureField[]).includes(f)) continue;
    if (i.record.grants.includes(`disclose:${f}`)) continue;
    const label = f === 'child_name' ? `mentions ${i.record.child.name.toLowerCase()}'s name` : REASON[f];
    reasons.push(label);
  }

  return { tier: reasons.length ? 'explicit' : 'standing', reasons, detected };
}
