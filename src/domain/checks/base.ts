import { z } from 'zod';
import type { Check } from '../types';

const always = () => true;

export const baseChecks: Check[] = [
  {
    id: 'base.accepting_new',
    pack: 'base',
    label: 'taking new patients',
    appliesWhen: always,
    ask: 'Are you currently accepting new pediatric neurology patients for ongoing epilepsy care?',
    disclosure: ['need'],
    answer: z.boolean(),
    importance: 'must',
  },
  {
    id: 'base.takes_plan',
    pack: 'base',
    label: 'accepts the health plan',
    appliesWhen: always,
    ask: 'Do you accept our health plan (named in this message) for new patients?',
    disclosure: ['plan_name'],
    answer: z.boolean(),
    importance: 'must',
  },
  {
    id: 'base.sees_age',
    pack: 'base',
    label: 'sees my child\'s age',
    appliesWhen: always,
    ask: 'Do you see children of the age given in this message?',
    disclosure: ['age'],
    answer: z.boolean(),
    importance: 'must',
  },
  {
    id: 'base.ongoing_care',
    pack: 'base',
    label: 'ongoing care, not just evaluation',
    appliesWhen: always,
    ask: 'Do you provide ongoing pediatric neurology and epilepsy management, or evaluation only?',
    disclosure: ['need'],
    answer: z.boolean(),
    importance: 'must',
  },
  {
    id: 'base.referral_required',
    pack: 'base',
    label: 'referral required',
    appliesWhen: always,
    ask: 'Do you require a referral before a new patient can be scheduled?',
    disclosure: ['need'],
    answer: z.boolean(),
    importance: 'preferred',
  },
  {
    id: 'base.earliest_slot',
    pack: 'base',
    label: 'earliest appointment',
    appliesWhen: always,
    ask: 'What is your earliest new-patient availability, or how long is the waitlist?',
    disclosure: ['need'],
    answer: z.object({ days: z.number().nullable(), waitlistWeeks: z.number().nullable() }),
    importance: 'preferred',
  },
];
