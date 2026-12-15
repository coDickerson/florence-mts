# florence: find & verify care

**Live:** https://florence-mts.vercel.app (open it on a phone or a narrow window)

## What I made

Leo is 7, autistic, and has epilepsy. His neurologist just retired. His mom, Dana, texts florence like any other contact, and florence takes it from there:

- **Finds** in-network pediatric neurologists near them.
- **Verifies** each one with the office itself: new patients, Dana's plan, Leo's age, ongoing epilepsy care, referral rules, earliest time, plus autism- and epilepsy-specific needs (sensory-friendly rooms, EEG with sedation, a seizure action plan).
- **Keeps a sourced record.** A fact only counts as "confirmed" if it's in the office's own words; directory listings stay "listed".
- **Follows up** when offices go quiet, and sets aside the ones that never answer, contradict themselves, or don't take the plan.
- **Sends Dana one clear update** when there's news, then books the one she picks.
- **Drafts everything and sends nothing sensitive without her approval.** Any message carrying Leo's name, DOB, member ID, diagnosis, or Dana's contact info waits for her to reply "yes" to the exact text, which florence texts her first. Approved messages can be undone for 30 seconds by texting "undo".
- If no in-network office can see Leo, it drafts a request asking the plan to cover an out-of-network specialist, using every office it contacted as evidence.

Each visitor gets a private sandbox with synthetic data. The offices are simulated, each with its own behavior: one is great, one has a waitlist, one never answers, one is wrongly listed as taking the plan, one asks for Leo's DOB first, one tries to manipulate the AI. Offices answer on a real-time schedule (hours to days), so use **demo controls** at the bottom to skip ahead (+24h) or to reply as an office. Tap **florence ›** at the top for **Search status** and **Sent in your name**, which shows everything sent in Dana's name and why it was allowed.

## Why I made it

The hard part of finding care for a kid like Leo isn't searching. It's **verifying**. In-network directories are full of "ghost" listings: HHS OIG found 28% of listed Medicaid behavioral-health providers couldn't be reached, and one Oregon audit put it near half. Parents of children with complex needs spend hours a week calling offices that turn out not to take their plan, not to see kids his age, or not to have openings for months. At 5+ hours a week of care coordination, forgone care roughly doubles (Vasan et al.).

So florence does the calling and the checking, and Dana only spends attention where it counts: picking an option and approving what goes out about her son.

Two principles shaped the build:

- **AI for language, code for decisions.** Claude reads Dana's texts (typos, bursts, "the closest one") and the offices' messy replies. Everything that touches privacy or commitments is plain code with database guarantees: what gets sent, to whom, when, what counts as verified, and what needs approval. The AI can propose; it can't act on its own.
- **Consent in tiers, enforced in code.** Questions that identify no one (need, age, plan, city) go out automatically. Anything identifying, or any commitment, needs Dana's approval of the exact text. Messages to anyone who isn't an office on the case are refused. The tier is computed from the text itself, never chosen by the model, and anything uncertain counts as sensitive.

## How it works

```
Dana (iMessage-style web app)
  │
  ▼
Turn runner: one at a time per household; waits for a pause so a burst of texts gets one answer
  ├─ Case engine (plain code): find offices → ask → read replies → verify → follow up → update Dana
  └─ Conversation agent (Claude Sonnet): answers Dana, acts only through guarded tools
Office reader (Claude Haiku): turns an office reply into findings, each with a verbatim quote
Postgres: drafts · approvals · outbox (each message sent exactly once) · append-only ledger
```

Criteria live in "check packs" (`src/domain/checks/`), so supporting another specialty means adding a pack. The provider directory and the office channel sit behind interfaces: synthetic and simulated today, swappable for a real directory (NPPES) and fax/email/phone.

## How to run it

Needs Node 20+ (built and tested on 24) and pnpm 10 (`corepack enable` gets it) plus an Anthropic API key. No database setup.

1. `pnpm install` (about 2 s with a warm cache; the "ignored build scripts" warning is harmless)
2. `cp .env.example .env.local`, then set `ANTHROPIC_API_KEY=...` in it. Leave `DATABASE_URL` and `SESSION_SECRET` alone: without `DATABASE_URL` it uses an embedded Postgres (PGlite) in `./.pglite`, created on first request.
3. `pnpm dev`, then open http://localhost:3000 (use `pnpm dev -p 3311` if 3000 is taken).
4. `pnpm test` runs 145 tests in about 25 s; they need no API key. `pnpm lint` and `pnpm exec tsc --noEmit` are clean.

**Try it** (or skip to the live link above):

- Text florence something like "Leo's neurologist retired, can you help find a new one?" and follow its lead.
- Tap **demo controls** (bottom) and use **+24h** to skip ahead so offices reply and follow-ups fire; the same sheet lets you reply as an office.
- Tap **florence ›** (top) for **Search status** and **Sent in your name**.

Production needs `DATABASE_URL` (Supabase transaction pooler), `ANTHROPIC_API_KEY` and `SESSION_SECRET` (32+ characters), then `pnpm db:migrate`.
