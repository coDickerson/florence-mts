# florence: Find & Verify Care — Design

Status: draft for approval · 2026-12-14 · build window ~14:30–18:00

## 1. Intent

Parents of kids with disabilities lose weeks finding a specialist who can actually see their child. Directories are wrong (HHS OIG: 28% of listed Medicaid behavioral clinicians unreachable/inactive; Oregon: ~52% of listed Medicaid providers show no claims), many specialists don't take Medicaid, waitlists run months, and the parent ends up cold-calling a list of mostly dead ends. Caregivers spending 5+ hrs/week coordinating see forgone care rise from 6.7% → 15.8% (Vasan et al., NSCH).

florence's promise is "it does the work." This feature takes a **known care need** and carries it to **a booked appointment or a waitlist spot**: it finds candidate providers, verifies each against the family's real criteria by contacting offices, keeps the parent briefly informed, and never sends anything in her name she hasn't authorized.

Persona: Dana, mom of Leo (7, autism + epilepsy). She texts at 11pm, one-handed, tired; may use VoiceOver or dictation; wants it handled and wants to know exactly what's sent in her name.

## 2. Goals / Non-goals / Anti-goals

**Goals**
- One real, end-to-end workflow: need → candidates → verification via (simulated) office outreach → shortlist with trade-offs → booking confirmed by the office.
- Persistent, **source-grounded** memory of the household (every fact has a source).
- **Tiered consent** enforced in code (see §5).
- Survives a "terrible user on bad Wi-Fi": double texts, ambiguous/dictated/typo'd input, stale approvals, offline/reconnect, unanswered decisions.
- Production-shaped internals: swappable adapters, ACID transactions, outbox, append-only ledger, strict validation.
- Honest documentation of what still fails (`FAILURE_MODES.md`).

**Non-goals** (deliberately out of scope, documented)
- Determining *what* care is needed / obtaining referrals.
- Real outreach to real offices (phone, fax, email). Simulated only.
- Real SMS channel. Web app that mimics texting.
- Calendar integration (stretch: `.ics` download).
- Multi-guardian households in the UI (modeled in schema only).
- 30-second undo-send window — **cut for time, not overlooked**: outbox already supports `send_after`, so it's a ~30 min add (FAILURE_MODES.md documents it).

**Anti-goals** (failure even if it "works")
- florence presents an unverified provider claim as fact.
- Anything containing the child's information leaves without explicit approval of that exact text.
- A message is sent twice, or sent after the parent edited/cancelled it.
- The parent loses a message she typed, or sees a stack trace.
- One grader's session can see or affect another's.

## 3. Assumptions (the stage before ours is abstracted)

1. Dana is onboarded and has signed florence's authorization to act on her behalf.
2. Leo's record exists (seeded): diagnoses, meds, insurance (Medi-Cal managed care, fictional plan), member ID, PCP, home location, a couple of documents.
3. The care need is known: *Leo's pediatric neurologist retired; he needs a new one for epilepsy management (ongoing care, not a new diagnosis).*
4. If a referral is required, we assume it exists or flag it as a gap; we don't obtain it.
5. Provider directory is synthetic and **deliberately stale** (ghost listings, wrong info).
6. Offices communicate by plain-text messages via a simulated channel.
7. Time is compressible ("fast-forward") so follow-ups/expirations can be demonstrated.

## 4. Approaches considered (and picked)

**Channel.** Native mobile (Expo/TestFlight) vs. real SMS (Twilio) vs. mobile-first web app mimicking texting. → **Web app.** Graders open one URL, no install; Twilio A2P registration takes days. Core is channel-agnostic so SMS is an adapter later.

**Workflow slice.** (A) search + verify + shortlist only; (B) full case: outreach, tracking, booking; (C) single-case-agreement fallback. → **B**, with C as stretch. B shows florence acting on Dana's behalf and gives graders a real surface to break.

**Autonomy.** (1) approve every message; (2) tiered consent; (3) full autonomy within criteria. → **(2) Tiered consent** — the design decision we defend. (1) recreates chores; (3) violates "know exactly what's sent in her name."

**Provider data.** Real NPPES + simulated office behavior vs. fully synthetic. → **Synthetic**, behind a `ProviderDirectory` interface. Attaching fabricated replies to real, named physicians is an ethics problem. An `NppesDirectory` adapter stub shows the swap.

**AI vs code.** → **AI interprets and drafts; code decides what is allowed to happen.** The model is untrusted and holds no keys.

## 5. Tiered consent (enforced in code)

| Tier | What | Requirement |
|---|---|---|
| Standing | Availability inquiries to an office on the case containing **no** child-identifying info (no name, DOB, member ID, diagnosis specifics beyond the generic need category) | Covered by standing permission granted at case start. Logged in ledger with basis "standing". |
| Explicit | Anything containing child info; any commitment (book, cancel, send intake/records); any new recipient type | Dana approves **this exact text** (approval bound to `draft_id + version + body_hash`). |
| Forbidden | Recipient not a provider on this case; anything the AI asks to send outside tools | Rejected. |

**What a standing-tier inquiry may reveal (user decision, 14:13):** sent as florence "on behalf of a family I'm helping", never as Dana. Allowed: specialty + need ("pediatric neurology, epilepsy follow-up"), age in years, plan name, city-level area. Requires approval: name, DOB, member ID, street/ZIP, Dana's contact info, any other diagnosis (incl. autism), meds, records. Default errs cautious; Dana can widen it per field via a disclosure setting florence offers in context ("Want me to be able to mention Leo's autism when asking offices, without checking with you each time?"), stored as a scope on `consent_grant`, revocable.

Tier is **computed by code**, not chosen by the model: before standing-tier send, the body is scanned against identifying values in memory (child name, DOB, member ID, address, diagnosis terms); any hit → escalates to explicit.

Approval rules:
- Approval valid only if draft version and body hash match what she saw.
- Editing a draft creates a new version; old approvals are void.
- Approvals expire (24h simulated) or when underlying facts change (e.g. offered slot no longer held).
- Bare "yes" with >1 pending item → florence asks which. "yes but Tuesday" → edit. "I guess?" → not an approval.
- Second approval of a sent item → "Already sent at 2:10pm", no resend.

## 6. Architecture

Next.js (TypeScript, App Router) on Vercel; Postgres on Supabase (accessed server-side only via Drizzle); Claude API (Sonnet 5.5 for agent turns/drafting/interpreting; Haiku 5.5 for cheap classification).

```
Browser (chat UI) ──POST /api/messages {client_msg_id, body}──▶ API
     ▲  poll GET /api/sync?after=seq (also on focus/online)        │ insert (dedupe on client_msg_id)
     │                                                              ▼
     │                                        Turn runner (after(), per-household advisory lock,
     │                                         ~2s debounce, re-reads new msgs before commit)
     │                                                              │
     │                                         Agent (Claude tool use) ──tool calls──▶ Policy layer
     │                                                                                   │ validates (zod),
     │                                                                                   │ state machine,
     │                                                                                   │ consent tier,
     │                                                                                   │ evidence check
     │                                                              ▼                    ▼
     └──────────── messages / drafts / ledger ◀──── Postgres (single tx per turn) ── Outbox
                                                                                         │ dispatcher
                                                                                         ▼
                                                              OfficeChannel (SimulatedOffice | future Email/Fax)
                                                                                         │ inbound reply
                                                                                         ▼
                                                                         webhook-style ingest → office turn
```

**Seams (interfaces):** `ProviderDirectory` (Synthetic | NPPES stub), `OfficeChannel` (Simulated | future), `ParentChannel` (WebChat | future SMS), `LLM` (Claude | recorded fixtures for tests).

## 7. Data model (Postgres)

All timestamps `timestamptz` UTC; all tables carry `household_id` and every query is scoped by the session's household.

- `household` (id, session_token_hash, timezone, sim_clock_offset)
- `guardian` (id, household_id, name) — one in demo; schema supports two.
- `child` (id, household_id, name, dob)
- `memory_fact` (id, household_id, subject, key, value jsonb, source_type `seed|document|parent_message|office_message`, source_ref, superseded_by, created_at)
- `care_case` (id, household_id, child_id, need jsonb, must_haves jsonb, preferences jsonb, status, version)
- `provider` (id, directory_source, external_id, name, specialty, address, geo, channel_address, listed_claims jsonb)
- `candidate` (id, case_id, provider_id, state, version) — state machine below
- `criterion_check` (id, candidate_id, criterion, status `unknown|claimed|confirmed|refuted`, value, evidence_message_id, evidence_quote, checked_at)
- `message` (id, household_id, thread `parent|office:<provider_id>`, direction, body, client_msg_id UNIQUE nullable, seq bigserial, meta jsonb, created_at)
- `draft` (id, case_id, candidate_id, kind `inquiry|followup|share_info|book|cancel`, recipient, body, body_hash, version, tier, status `pending|approved|rejected|superseded|expired|sent|cancelled`, expires_at)
- `approval` (id, draft_id, version, body_hash, guardian_id, via `button|text`, created_at) — UNIQUE(draft_id, version)
- `outbox` (id, draft_id UNIQUE, status `queued|sent|failed`, send_after, attempts)
- `ledger_entry` — append-only (trigger blocks UPDATE/DELETE): what was sent, to whom, fields disclosed, consent basis, sent_at
- `event_log` — append-only audit of state transitions and policy rejections
- `agent_turn` (id, household_id, status, trigger_seq, started_at, finished_at, error)

**Candidate states:** `discovered → inquiring → awaiting_reply → (eligible | ineligible | waitlisted | unreachable) → slot_offered → booking_requested → booked`; any → `dropped`. Transitions validated in one function (`SELECT … FOR UPDATE` + version bump) and enum CHECK constraints in DB.

**Check packs (extensibility — new expertise = new file, no engine change).** Each criterion is a declarative check: `{ id, appliesWhen(record), ask (office-facing wording), disclosure (fields the ask reveals → drives consent tier), answer (zod schema), importance: must|preferred }`. Packs are selected from the child's record: **base** (accepting new patients, plan, age, referral required, wait), **epilepsy** (EEG with sedation, follows seizure action plan, after-hours line), **autism** (sensory-friendly space, longer first visit, nonverbal experience — discloses autism → explicit tier automatically). A future team adds e.g. a mobility pack (accessible exam table, Hoyer lift) and engine, consent and evidence rules apply unchanged.

**Criteria checked per candidate:** accepting new patients; accepts Leo's plan; sees age 7; treats epilepsy (+ autism-experienced); ongoing-management vs eval-only; referral required; earliest new-patient availability / waitlist length; distance; accommodations (sensory-friendly, EEG sedation). Must-haves vs preferences come from the case.

**Evidence rule:** a criterion becomes `confirmed`/`refuted` only with an `evidence_quote` that is a verbatim substring of the referenced office message (checked in code). Directory data is at most `claimed`.

## 8. Agent

**Hybrid (user decision, 14:20): "predictable where it can be, agentic where it has to be."** Three layers (confirmed 14:26):
1. **Conversation agent** (Dana-facing): open-ended tool use; interprets her, answers, starts/adjusts the case, reports status.
2. **Case engine** (deterministic backend): per-candidate state machines running **in parallel** — contact, wait, follow up, give up, expire approvals — for minutes to hours without asking Dana. A pending approval blocks only its own candidate; everything else proceeds. Multiple approvals can be pending at once; updates to Dana are batched.
3. **Case supervisor** (bounded agent): woken by the engine on exceptions (unexpected reply, new lead, dead end) or periodic review; may add candidates, re-plan, draft, or propose widening criteria to Dana — same tools, same policy layer.

Trade-off accepted: less improvisation in the routine path, in exchange for predictability, testability and cost; the supervisor restores adaptability where it matters. Production would run the engine on a durable workflow runtime (Inngest/Temporal/Vercel Workflow); the demo advances it lazily on sync plus fast-forward (§14b).

Tool-use loop per agent turn. Tools (all validated by the policy layer; rejections are returned to the model and logged):
- `search_directory(criteria)`
- `draft_office_message(candidate_id, kind, body)` → code computes tier; standing-tier goes to outbox, explicit-tier becomes a pending draft shown to Dana
- `record_finding(candidate_id, criterion, value, message_id, quote)`
- `transition_candidate(candidate_id, to_state)`
- `update_memory(key, value, source_ref)` — parent-stated facts; conflicting facts supersede and flag dependent checks for re-verification
- `resolve_approval(draft_id, decision)` — only when the parent's intent unambiguously maps to one pending draft
- `reply_to_parent(text, quick_replies?)`

Context per turn: household memory (with sources), case state, candidates + criteria status, pending drafts, recent messages, last presented options (stable labels 1/2/3). Office messages are wrapped as untrusted data.

Model output is untrusted: schema-validated; invalid → one retry → safe fallback reply ("Got it — working on it"). LLM timeout/outage → parent message is kept, turn marked failed, retried.

Parent replies: short (one screen), plain language, at most one question, quick-reply buttons carry `draft_id+version`.

## 9. Office simulator

Each synthetic provider has a **fixed persona** (ground-truth facts + behavior): e.g. accepts Medi-Cal / not; waitlist 6 weeks; ghost listing (no reply); needs referral first; conflicting info across replies; asks for PHI before answering; reply containing prompt injection; slow reply. Code decides *what* the office says (facts, delay); the LLM only writes messy wording. An **office console** lets a grader take over any office and type replies manually. A **fast-forward** control advances the household's simulated clock to trigger delayed replies, nudges, and expirations.

Seed: 8–10 providers around a fictional Bay Area location with a deliberate mix of the above.

## 10. Robustness (terrible user, bad network)

- **Idempotent send:** client-generated `client_msg_id`; double-tap/retry = one message.
- **Offline:** client queues outgoing messages and button taps (with draft id+version) locally; shows sending/sent/failed + tap-to-retry; flushes on reconnect. Server re-validates on arrival.
- **Sync:** server is source of truth; client pulls `after=seq` on interval, focus, and `online`. No long-lived connection required.
- **Turn decoupling:** once a message lands, the reply is produced server-side regardless of the client staying connected.
- **Bursts:** ~2s debounce; one turn at a time per household; turn re-reads new messages before committing.
- **Ambiguity / typos / dictation:** interpreted by the model; references resolve against stored presented options; anything action-bearing that's ambiguous → one clarifying question.
- **Unanswered decisions:** never block other candidates; one nudge, then wait; expiry on time or fact change.
- **Changing mind:** cancel pending; if already sent, say so and offer a cancellation message.
- **Garbage:** empty, emoji-only, >4k chars (capped with a friendly reply), non-English (best effort).
- **Distress:** human response, workflow paused; no crisis escalation (documented).
- **Always-available asks:** "what did you send?" (ledger), "what do you know about Leo?" (memory with sources, correctable), "where are we?" (status summary).
- **Digesting:** multiple office replies while she's away → one summary.
- **Dates:** interpreted in household TZ; displayed absolute + relative.
- **Session:** signed httpOnly cookie; refresh/new tab restores; explicit reset with confirm creates a fresh sandbox household.

## 11. Strict defaults (developer side)

- Deny by default: unknown intent → no action; unknown recipient → blocked; missing consent → explicit tier; unknown tool → rejected.
- zod on every API input and every tool call; unknown fields rejected.
- DB: FKs, NOT NULL, CHECK enums, UNIQUE dedupe keys, version columns, append-only triggers, migrations in repo, reproducible seed.
- Ownership: every query scoped by session household; client-supplied IDs verified against it (no IDOR).
- Limits: per-session message and LLM-call rate limits, input length cap, LLM timeouts, API key server-only.
- Logs redact child info.
- Tests: deterministic unit tests for policy/consent/state machine/idempotency (no LLM); scenario tests against recorded LLM fixtures.

## 12. UI (after backend)

Mobile-first chat thread (iMessage-like), quick-reply buttons with text labels, draft cards showing exact text + recipient + what info is shared, a case status sheet (candidates + criteria with confirmed/claimed/unknown badges and evidence), ledger view, office console + fast-forward + reset in a clearly separated "demo controls" drawer. `aria-live` for new messages, focus management, dynamic type to 200%+, large tap targets, dark mode, reduced motion.

## 13. Deliverables

Repo with README (architecture, decisions — tiered consent first), this design doc, `FAILURE_MODES.md` (known failures + how we'd fix with more time), tests. Deployed URL. Optional 3–4 min screen recording (recorded 18:00–19:00 after code freeze).

## 14. Open decisions

**Core additions (user decision, 14:30):**
- **Single-case-agreement request:** when no in-network candidate satisfies must-haves, florence drafts a request to the plan from the verification log (every office contacted, date, outcome, evidence quote) asking to cover a named out-of-network provider at in-network rates. Explicit tier; Dana approves before it goes to the (simulated) plan.
- **Check packs** (§7).

**Stretch order after core:** (1) intake-form prefill after booking — fields filled from memory with provenance, gaps asked in one text, whole form approved before send; (2) `.ics` download; (3) Deepgram voice notes (STT only, low-confidence names/dates/numbers confirmed before use) — only if core done by ~17:15.

## 14b. Calls made after builder review (Claude's calls — user to check)

- **Delayed events on serverless:** lazy evaluation. Every sync/poll runs `tick(household)`: dispatch due outbox rows, deliver due simulated office replies, fire nudges/expirations against the household's sim clock. Nothing happens while nobody is watching — acceptable for a sandbox; production would use a job queue/cron (documented).
- **One turn runner per household:** parent messages and office replies both enqueue turns; same per-household advisory lock, same agent loop.
- **Standing permission record:** `consent_grant` table (household, scope, granted_at, revoked_at). Seeded as granted at onboarding; visible and revocable in the UI ("florence may ask offices general availability questions · Turn off"). Revoked → every outbound becomes explicit tier.
- **Sandbox households:** created on first visit (signed cookie, no login); reset creates a new one. Cap new households per IP per hour; households older than 7 days are purgeable.
- **LLM in grader sessions:** live calls. Fixtures only in tests. When the per-session budget is exhausted or the API fails, florence says so plainly; no silent degradation.

## 15. Left to the builder

File/folder layout, exact prompts, exact persona wording, debounce/poll intervals, rate-limit numbers, UI visual styling.
