import type { ZodTypeAny } from 'zod';

export type Tier = 'standing' | 'explicit' | 'forbidden';

export type DisclosureField =
  | 'need'
  | 'age'
  | 'plan_name'
  | 'city'
  | 'child_name'
  | 'dob'
  | 'member_id'
  | 'address'
  | 'guardian_contact'
  | 'dx:autism'
  | 'meds'
  | 'records';

/** Fields a standing-tier (no approval) message may reveal. Everything else needs Dana. */
export const STANDING_ALLOWED: readonly DisclosureField[] = ['need', 'age', 'plan_name', 'city'];

export const DRAFT_KINDS = ['inquiry', 'followup', 'share_info', 'book', 'cancel', 'sca', 'intake'] as const;
export type DraftKind = (typeof DRAFT_KINDS)[number];
/** Kinds that are commitments or share records: always explicit approval. */
export const ALWAYS_EXPLICIT: readonly DraftKind[] = ['share_info', 'book', 'cancel', 'sca', 'intake'];

export const DRAFT_STATUSES = ['pending', 'approved', 'rejected', 'superseded', 'expired', 'sent', 'cancelled'] as const;
export type DraftStatus = (typeof DRAFT_STATUSES)[number];

export const CANDIDATE_STATES = [
  'discovered',
  'inquiring',
  'awaiting_reply',
  'eligible',
  'ineligible',
  'waitlisted',
  'unreachable',
  'slot_offered',
  'booking_requested',
  'booked',
  'dropped',
] as const;
export type CandidateState = (typeof CANDIDATE_STATES)[number];

export const CRITERION_STATUSES = ['unknown', 'claimed', 'confirmed', 'refuted', 'conflicting'] as const;
export type CriterionStatus = (typeof CRITERION_STATUSES)[number];

export interface HouseholdRecord {
  householdId: string;
  guardian: { id: string; name: string; phone: string; email: string };
  child: { id: string; name: string; dob: string; ageYears: number };
  diagnoses: string[];
  meds: string[];
  plan: { name: string; memberId: string };
  city: string;
  address: string;
  zip: string;
  /** e.g. 'standing_inquiries', 'disclose:dx:autism' (active, unrevoked) */
  grants: string[];
}

export interface Check {
  id: string;
  pack: string;
  label: string;
  appliesWhen(r: HouseholdRecord): boolean;
  /** Office-facing question wording (must only reveal what `disclosure` declares). */
  ask: string;
  disclosure: DisclosureField[];
  answer: ZodTypeAny;
  importance: 'must' | 'preferred';
}

export type ApproveResult =
  | { ok: true; draftId: string }
  | {
      ok: false;
      reason: 'not_found' | 'not_pending' | 'already_sent' | 'stale_version' | 'hash_mismatch' | 'expired';
    };
