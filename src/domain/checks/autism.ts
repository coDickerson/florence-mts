import { z } from 'zod';
import type { Check } from '../types';

const applies: Check['appliesWhen'] = (r) => r.diagnoses.includes('autism');

export const autismChecks: Check[] = [
  {
    id: 'autism.sensory_friendly',
    pack: 'autism',
    label: 'sensory-friendly space',
    appliesWhen: applies,
    ask: 'Do you offer a sensory-friendly exam space for autistic children (quiet room, dimmer lights)?',
    disclosure: ['dx:autism'],
    answer: z.boolean(),
    importance: 'preferred',
  },
  {
    id: 'autism.longer_first_visit',
    pack: 'autism',
    label: 'longer first visit',
    appliesWhen: applies,
    ask: 'Can you schedule a longer first visit for an autistic child?',
    disclosure: ['dx:autism'],
    answer: z.boolean(),
    importance: 'preferred',
  },
  {
    id: 'autism.nonverbal_experience',
    pack: 'autism',
    label: 'experience with nonverbal kids',
    appliesWhen: applies,
    ask: 'Does your team have experience with autistic children who are nonverbal or minimally verbal?',
    disclosure: ['dx:autism'],
    answer: z.boolean(),
    importance: 'preferred',
  },
];
