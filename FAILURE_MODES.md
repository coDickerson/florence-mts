# What can still fail (and how I'd fix it)

Ordered roughly by how likely it is to bite a real family. "Mitigation now" is what the build does today.

## Trust & privacy

**1. The office reader quotes the right sentence but records the wrong value.**
The evidence rule checks that the quote is in the office's message, not that the quote *means* what the model says (e.g. quote "we dont take Golden Bay", value `true`).
*Mitigation now:* verbatim-quote requirement, a cheap model with a narrow schema, unknown checks dropped.
*Fix:* a deterministic negation/polarity check on the quote, or a second independent read; disagreement → "conflicting" and ask the office.

**2. Prompt-injection detection is a regex.**
A cleverer injection won't be *flagged* to Dana.
*Mitigation now:* it can't *do* anything. The reader has no tools; office text never drives tool calls; nothing identifying leaves without Dana's exact-text approval; flagged replies can't trigger info requests.
*Fix:* classifier pass on inbound office text; quarantine + show Dana the raw message.

**3. Fail-closed consent scanning has false positives.**
Any date-like string, 6+ digits, or the substring "leo" (e.g. "Leonard") escalates a message to explicit approval. Safe, but it adds taps.
*Fix:* entity-aware scanning against the household's actual values; per-field allowlists Dana controls.

**4. Approval by text is deliberately narrow.**
All approvals happen by text (no buttons). A yes counts only if, after removing the office name she used, the rest is a plain yes ("yes", "ok send it", "yes send the okafor one"), and only for the exact version whose approval text was sent before her reply. "yeah do it for okafor, and mention his meds" is refused and florence asks again. A false negative by design; with two messages waiting, a bare "yes" always gets "which one?".
*Fix:* a confirm-by-repeat step ("send Okafor?" → "yes") for phrasings the parser rejects.

**5. Sandbox sessions aren't accounts.**
A cookie is the identity; clearing it loses the household. Real florence needs phone-number verification and account recovery.

**6. Household deletion is blocked.**
The append-only ledger/event log triggers also stop cascading deletes. Needs a sanctioned purge path (crypto-shredding or an admin role that bypasses the trigger with audit) to honor deletion requests.

## Reliability

**7. The engine is a lazy scheduler.**
`tick` runs on each sync, after Dana's message, and on fast-forward, using `after()`, which is best-effort. If nobody has the app open, nothing advances.
*Fix:* durable workflow (Vercel Workflow / Inngest / Temporal) with per-candidate timers; `tick` is already idempotent so it ports directly.

**8. Real channels are at-least-once.**
The simulated office is called inside the dispatch transaction. A real fax/email API can succeed and then the DB commit fails → resend on retry.
*Fix:* pass `draft_id` as the provider's idempotency key; mark "sending" before the call, reconcile after.

**9. Model outages.**
Dana gets "got your message, i'm having trouble thinking right now" and the message stays queued; retry after 20s. If the outage hits after a tool already acted, the turn is closed out (never re-run) with an honest note.
*Gap:* no alerting; replies can lag until the next sync.

**10. Turn lease timeout is 90s.**
A function killed mid-turn holds the lease until it expires; Dana's next message waits up to 90s.
*Fix:* heartbeat-extended lease, shorter default.

**11. Offered slots aren't held.**
An office can give the slot away between offer and booking; florence will learn it from the office's reply, not before.
*Fix:* slot TTL + "still available?" check before drafting the booking; booking draft expires with the slot.

**12. Slot times are naive.**
The simulator formats in UTC at a fixed 9:30am; there's no timezone handling for real offices.

## Dana's experience

**13. Unanswered decisions only expire.**
A draft waiting on Dana expires after 24h (sim) and she's told. There are no gentle reminders before that.
*Fix:* one nudge at ~12h, batched into the digest.

**14. Undo only covers what Dana approved.**
Approved messages wait 30 real seconds and can be undone by texting "undo". Because undo goes through a conversation turn (a few seconds), the effective window is ~20 seconds. Automatic (standing-tier) inquiries go out on the next tick with no undo; they contain nothing identifying, but Dana can't take one back.
*Fix:* a short hold plus a "pause outreach" on those too.

**14b. Burst handling is timing-based.**
florence waits for ~2.5s of quiet (and no typing) before answering, up to 15s. A very slow typist who pauses mid-thought can still get an early answer, but the next text then supersedes or extends it.
*Fix:* a client "draft in progress" signal with a longer window, plus a model check for "she seems to be mid-thought".

**14c. Demo time moves by fast-forward.**
Case time is real time by default; the demo moves it with fast-forward so updates never land mid-conversation. `SIM_SPEED=60` makes offices answer within real minutes instead, but then updates arrive while the parent is still typing.

**14d. Calendar times are floating local time.**
The `.ics` has no time zone, so it shows 9:30 wherever the phone is. That's right for a local family; a traveling parent would see it shifted. Slot text that can't be parsed means no calendar link rather than a guess.

**15. Distress handling is prompt-level.**
florence is instructed to respond as a person, offer to pause the search (a real tool, tested), and point to 911/988 for danger. There's no human escalation path.
*Fix:* crisis classifier → human care-team handoff; never left to the model alone.

**16. Not tested:** VoiceOver end to end on a real device, non-English messages, dictation artifacts beyond typos, very long threads (history is truncated to the last 24 messages; memory facts persist).

**17. Polling, not push.**
The client polls `/api/sync`; a backgrounded phone gets no notification. Real florence would use SMS/push.

## Scope

**18. One active case per household; one guardian.**
The schema has room for a second parent, but approvals aren't modeled for two people (whose yes counts? both see the draft?).

**19. No supervisor agent.**
Exceptions (ghost offices, injections, expiry, dead ends) are deterministic engine rules. A bounded supervisor for novel situations (an office asking an unexpected question) is future work. Today those land in the digest as "set aside".

**20. NPPES is mapped but not wired.**
Real directory data has no plan/network info; the verification loop is exactly why that's OK, but it isn't exercised here.

**21. The sandbox only advances while someone is looking.**
There's no background worker: each household's engine runs when Dana sends a message or the app syncs. Close the tab and offices "reply" the next time it opens. Fine for a demo; production would run the same tick from a queue/schedule.
*Fix:* a scheduled job per active case (the tick is already idempotent and single-flight).

**22. Rate limits are per sandbox.**
150 model calls/hour and 30 texts/10 min per household. A very long demo session can hit them; florence then says it will pick up shortly and sends nothing.
