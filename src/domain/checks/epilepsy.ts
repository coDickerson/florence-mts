import { z } from 'zod';
import type { Check } from '../types';

const applies: Check['appliesWhen'] = (r) => r.diagnoses.includes('epilepsy');

export const epilepsyChecks: Check[] = [
  {
    id: 'epilepsy.eeg_sedation',
    pack: 'epilepsy',
    label: 'EEG with sedation available',
    appliesWhen: applies,
    ask: 'Can you arrange EEGs with sedation for children when needed?',
    disclosure: ['need'],
    answer: z.boolean(),
    importance: 'preferred',
  },
  {
    id: 'epilepsy.seizure_plan',
    pack: 'epilepsy',
    label: 'writes a seizure action plan',
    appliesWhen: applies,
    ask: 'Do you provide a written seizure action plan for school and caregivers?',
    disclosure: ['need'],
    answer: z.boolean(),
    importance: 'preferred',
  },
  {
    id: 'epilepsy.after_hours',
    pack: 'epilepsy',
    label: 'after-hours line',
    appliesWhen: applies,
    ask: 'Is there an after-hours phone line for urgent seizure questions?',
    disclosure: ['need'],
    answer: z.boolean(),
    importance: 'preferred',
  },
];
