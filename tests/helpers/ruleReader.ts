import type { z } from 'zod';
import { FixtureLLM } from '@/agent/llm';

/** Deterministic office-reply reader for the template phraser's wording (tests only). */
const RULES: [RegExp, string, unknown][] = [
  [/we're taking new pts\./, 'base.accepting_new', true],
  [/not taking new pts right now\./, 'base.accepting_new', false],
  [/we do take [^.]+\./, 'base.takes_plan', true],
  [/we dont take [^.]+\./, 'base.takes_plan', false],
  [/stopped taking [^\n]+/, 'base.takes_plan', false],
  [/sees kids [0-9-]+\./, 'base.sees_age', true],
  [/doesnt see pts that age\./, 'base.sees_age', false],
  [/ongoing care\/f\/u is fine\./, 'base.ongoing_care', true],
  [/eval only, no ongoing f\/u\./, 'base.ongoing_care', false],
  [/need a referral from pcp first\./, 'base.referral_required', true],
  [/no referral needed\./, 'base.referral_required', false],
];

export class RuleReaderLLM extends FixtureLLM {
  override async structured<T extends z.ZodType>(req: { schema: T } & Record<string, unknown>) {
    this.calls.push({ kind: 'structured', req });
    const body = /<office_message>\n([\s\S]*)\n<\/office_message>/.exec(String(req.user))?.[1] ?? '';
    const findings = RULES.flatMap(([re, checkId, value]) => {
      const m = re.exec(body);
      return m ? [{ checkId, value, quote: m[0] }] : [];
    });
    const slot = /earliest new pt appt is ([^.]+)\./.exec(body);
    const wait = /waitlist is about (\d+) weeks/.exec(body);
    if (slot) findings.push({ checkId: 'base.earliest_slot', value: { days: 20, waitlistWeeks: null }, quote: slot[0] });
    if (wait) findings.push({ checkId: 'base.earliest_slot', value: { days: null, waitlistWeeks: Number(wait[1]) }, quote: wait[0] });
    const booked = /ok booked, see you ([^.]+)\./.exec(body);
    const out = {
      findings,
      offeredSlot: slot ? slot[1] : booked ? booked[1] : null,
      bookingConfirmed: !!booked,
      requestsInfo: [
        ...(/DOB|date of birth/i.test(body) ? ['dob'] : []),
        ...(/full name/i.test(body) ? ['child_name'] : []),
        ...(/member ID/i.test(body) ? ['member_id'] : []),
      ],
      unrelated: false,
    };
    const parsed = req.schema.safeParse(out);
    return (parsed.success ? parsed.data : null) as z.infer<T> | null;
  }
}
