import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { CANDIDATE_STATES, CRITERION_STATUSES, DRAFT_KINDS, DRAFT_STATUSES } from '@/domain/types';

const id = () => uuid('id').primaryKey().defaultRandom();
const ts = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => ts('created_at').notNull().defaultNow();
const householdRef = () =>
  uuid('household_id')
    .notNull()
    .references(() => households.id, { onDelete: 'cascade' });
const inList = (col: string, values: readonly string[]) =>
  sql.raw(`${col} in (${values.map((v) => `'${v}'`).join(', ')})`);

export const households = pgTable('household', {
  id: id(),
  sessionTokenHash: text('session_token_hash').notNull().unique(),
  timezone: text('timezone').notNull().default('America/Los_Angeles'),
  simClockOffsetMs: bigint('sim_clock_offset_ms', { mode: 'number' }).notNull().default(0),
  /** Lease so only one worker runs florence for a household at a time (pooler-safe, unlike session advisory locks). */
  turnLeaseUntil: timestamp('turn_lease_until', { withTimezone: true }),
  /** Dana is composing (client pings while she types); florence waits rather than answering half a thought. */
  typingUntil: timestamp('typing_until', { withTimezone: true }),
  lastTurnFailedAt: timestamp('last_turn_failed_at', { withTimezone: true }),
  createdIp: text('created_ip'),
  createdAt: createdAt(),
});

export const guardians = pgTable('guardian', {
  id: id(),
  householdId: householdRef(),
  name: text('name').notNull(),
  phone: text('phone').notNull(),
  email: text('email').notNull(),
});

export const children = pgTable('child', {
  id: id(),
  householdId: householdRef(),
  name: text('name').notNull(),
  dob: text('dob').notNull(), // ISO date
});

export const memoryFacts = pgTable(
  'memory_fact',
  {
    id: id(),
    householdId: householdRef(),
    subject: text('subject').notNull(), // 'child' | 'guardian' | 'household'
    key: text('key').notNull(),
    value: jsonb('value').notNull(),
    sourceType: text('source_type').notNull(),
    sourceRef: text('source_ref').notNull(),
    supersededBy: uuid('superseded_by'),
    createdAt: createdAt(),
  },
  (t) => [
    check('memory_source_type_ck', inList('source_type', ['seed', 'document', 'parent_message', 'office_message'])),
    index('memory_household_key_idx').on(t.householdId, t.key),
  ],
);

export const consentGrants = pgTable('consent_grant', {
  id: id(),
  householdId: householdRef(),
  scope: text('scope').notNull(), // 'standing_inquiries' | 'disclose:<field>'
  grantedAt: ts('granted_at').notNull().defaultNow(),
  revokedAt: ts('revoked_at'),
});

export const careCases = pgTable(
  'care_case',
  {
    id: id(),
    householdId: householdRef(),
    childId: uuid('child_id')
      .notNull()
      .references(() => children.id),
    need: jsonb('need').notNull(), // { specialty, visitType, summary }
    mustHaves: jsonb('must_haves').notNull().default(sql`'[]'::jsonb`),
    preferences: jsonb('preferences').notNull().default(sql`'{}'::jsonb`),
    status: text('status').notNull().default('active'),
    version: integer('version').notNull().default(1),
    createdAt: createdAt(),
  },
  () => [check('case_status_ck', inList('status', ['active', 'paused', 'booked', 'sca_pending', 'closed']))],
);

export const providers = pgTable(
  'provider',
  {
    id: id(),
    householdId: householdRef(), // per-sandbox copy so graders can't affect each other
    directorySource: text('directory_source').notNull(),
    externalId: text('external_id').notNull(),
    name: text('name').notNull(),
    specialty: text('specialty').notNull(),
    address: text('address').notNull(),
    city: text('city').notNull(),
    distanceMi: doublePrecision('distance_mi').notNull(),
    channelAddress: text('channel_address').notNull(),
    personaId: text('persona_id'), // simulated office behavior
    listedClaims: jsonb('listed_claims').notNull().default(sql`'{}'::jsonb`),
    inNetwork: boolean('in_network').notNull().default(true),
    retrievedAt: ts('retrieved_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('provider_household_ext_uq').on(t.householdId, t.directorySource, t.externalId)],
);

export const candidates = pgTable(
  'candidate',
  {
    id: id(),
    householdId: householdRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => careCases.id, { onDelete: 'cascade' }),
    providerId: uuid('provider_id')
      .notNull()
      .references(() => providers.id),
    state: text('state').notNull().default('discovered'),
    version: integer('version').notNull().default(1),
    followups: integer('followups').notNull().default(0),
    lastOutboundAt: ts('last_outbound_at'),
    lastInboundAt: ts('last_inbound_at'),
    offeredSlots: jsonb('offered_slots').notNull().default(sql`'[]'::jsonb`),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('candidate_state_ck', inList('state', CANDIDATE_STATES)),
    uniqueIndex('candidate_case_provider_uq').on(t.caseId, t.providerId),
  ],
);

export const criterionChecks = pgTable(
  'criterion_check',
  {
    id: id(),
    householdId: householdRef(),
    candidateId: uuid('candidate_id')
      .notNull()
      .references(() => candidates.id, { onDelete: 'cascade' }),
    checkId: text('check_id').notNull(),
    status: text('status').notNull().default('unknown'),
    value: jsonb('value'),
    evidenceMessageId: uuid('evidence_message_id'),
    evidenceQuote: text('evidence_quote'),
    checkedAt: ts('checked_at'),
  },
  (t) => [
    check('criterion_status_ck', inList('status', CRITERION_STATUSES)),
    uniqueIndex('criterion_candidate_check_uq').on(t.candidateId, t.checkId),
  ],
);

export const messages = pgTable(
  'message',
  {
    id: id(),
    householdId: householdRef(),
    seq: bigserial('seq', { mode: 'number' }).notNull(),
    thread: text('thread').notNull(), // 'parent' | 'office'
    providerId: uuid('provider_id').references(() => providers.id),
    direction: text('direction').notNull(), // 'in' (to florence) | 'out' (from florence)
    author: text('author').notNull(), // 'dana' | 'florence' | 'office'
    body: text('body').notNull(),
    clientMsgId: text('client_msg_id'),
    processedAt: ts('processed_at'),
    meta: jsonb('meta').notNull().default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
  },
  (t) => [
    check('message_thread_ck', inList('thread', ['parent', 'office'])),
    check('message_direction_ck', inList('direction', ['in', 'out'])),
    check('message_author_ck', inList('author', ['dana', 'florence', 'office'])),
    check('message_office_has_provider_ck', sql`thread <> 'office' or provider_id is not null`),
    uniqueIndex('message_client_msg_uq').on(t.householdId, t.clientMsgId),
    index('message_household_seq_idx').on(t.householdId, t.seq),
  ],
);

export const drafts = pgTable(
  'draft',
  {
    id: id(),
    householdId: householdRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => careCases.id, { onDelete: 'cascade' }),
    candidateId: uuid('candidate_id').references(() => candidates.id),
    kind: text('kind').notNull(),
    recipientProviderId: uuid('recipient_provider_id').references(() => providers.id),
    recipientLabel: text('recipient_label').notNull(),
    body: text('body').notNull(),
    bodyHash: text('body_hash').notNull(),
    disclosed: jsonb('disclosed').notNull().default(sql`'[]'::jsonb`),
    version: integer('version').notNull().default(1),
    tier: text('tier').notNull(),
    tierReasons: jsonb('tier_reasons').notNull().default(sql`'[]'::jsonb`),
    status: text('status').notNull().default('pending'),
    expiresAt: ts('expires_at'),
    /** Real (wall-clock) time the current version's text was created. Text approvals only count for versions Dana saw before replying. */
    contentAt: ts('content_at').notNull().defaultNow(),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  () => [
    check('draft_kind_ck', inList('kind', DRAFT_KINDS)),
    check('draft_status_ck', inList('status', DRAFT_STATUSES)),
    check('draft_tier_ck', inList('tier', ['standing', 'explicit', 'forbidden'])),
  ],
);

export const approvals = pgTable(
  'approval',
  {
    id: id(),
    householdId: householdRef(),
    draftId: uuid('draft_id')
      .notNull()
      .references(() => drafts.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    bodyHash: text('body_hash').notNull(),
    guardianId: uuid('guardian_id').references(() => guardians.id),
    via: text('via').notNull(), // 'button' | 'text' | 'standing'
    createdAt: createdAt(),
  },
  (t) => [
    check('approval_via_ck', inList('via', ['button', 'text', 'standing'])),
    uniqueIndex('approval_draft_version_uq').on(t.draftId, t.version),
  ],
);

export const outbox = pgTable(
  'outbox',
  {
    id: id(),
    householdId: householdRef(),
    draftId: uuid('draft_id')
      .notNull()
      .references(() => drafts.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('queued'),
    sendAfter: ts('send_after').notNull().defaultNow(),
    attempts: integer('attempts').notNull().default(0),
    sentAt: ts('sent_at'),
  },
  (t) => [
    check('outbox_status_ck', inList('status', ['queued', 'sent', 'failed', 'cancelled'])),
    uniqueIndex('outbox_draft_uq').on(t.draftId),
  ],
);

export const ledgerEntries = pgTable('ledger_entry', {
  id: id(),
  householdId: householdRef(),
  draftId: uuid('draft_id').notNull(),
  recipientLabel: text('recipient_label').notNull(),
  body: text('body').notNull(),
  disclosed: jsonb('disclosed').notNull(),
  basis: text('basis').notNull(), // 'standing' | 'approved'
  sentAt: ts('sent_at').notNull().defaultNow(),
});

export const eventLog = pgTable('event_log', {
  id: id(),
  householdId: householdRef(),
  type: text('type').notNull(),
  data: jsonb('data').notNull().default(sql`'{}'::jsonb`),
  createdAt: createdAt(),
});

export const simReplies = pgTable('sim_reply', {
  id: id(),
  householdId: householdRef(),
  providerId: uuid('provider_id')
    .notNull()
    .references(() => providers.id),
  deliverAt: ts('deliver_at').notNull(),
  body: text('body').notNull(),
  delivered: boolean('delivered').notNull().default(false),
});

export const presentedOptions = pgTable('presented_options', {
  id: id(),
  householdId: householdRef(),
  messageId: uuid('message_id').notNull(),
  labels: jsonb('labels').notNull(), // [{ label: '1', ref: { type, id } }]
  createdAt: createdAt(),
});

export const agentTurns = pgTable('agent_turn', {
  id: id(),
  householdId: householdRef(),
  kind: text('kind').notNull(), // 'parent' | 'supervisor'
  status: text('status').notNull().default('running'),
  steps: integer('steps').notNull().default(0),
  error: text('error'),
  startedAt: ts('started_at').notNull().defaultNow(),
  finishedAt: ts('finished_at'),
});

export const rateEvents = pgTable(
  'rate_event',
  {
    id: id(),
    householdId: householdRef(),
    bucket: text('bucket').notNull(), // 'parent_msg' | 'llm_call' | 'office_console'
    createdAt: createdAt(),
  },
  (t) => [index('rate_event_bucket_idx').on(t.householdId, t.bucket, t.createdAt)],
);
