/** How each disclosed field is described to Dana. */
export const FIELD_LABEL: Record<string, string> = {
  need: 'the care need',
  age: "leo's age",
  plan_name: 'your plan name',
  city: 'your city',
  child_name: "Leo's name",
  dob: 'his date of birth',
  member_id: 'his member ID',
  address: 'your address',
  guardian_contact: 'your name and contact info',
  'dx:autism': 'that Leo is autistic',
  meds: 'his medications',
  records: 'records',
};

/** Fields that identify no one; never listed as "shared". */
export const NON_IDENTIFYING = ['need', 'age', 'plan_name', 'city'];

export const sharedList = (fields: unknown) =>
  ((fields as string[]) ?? []).filter((f) => !NON_IDENTIFYING.includes(f)).map((f) => FIELD_LABEL[f] ?? f);
