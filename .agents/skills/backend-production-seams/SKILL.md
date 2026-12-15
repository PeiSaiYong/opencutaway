---
name: backend-production-seams
description: >-
  Production backend, database, migration, queue, scheduler, and live-cost verification guardrails
  (live queue/spend audits by triggerSource and scheduling delay, historical+live cross-seam tests,
  hard depth/rate loop caps, pause/budget deferral without burning retries or blocking $0 archival,
  bounded catch-up cron windows, SQL filter-before-LIMIT, atomic JSONB/CAS, SET DEFAULT backfills,
  same-commit dead-code deletion, and no dead-click lookalike pills).
  Read automatically whenever working on backend APIs, databases, SQL migrations, background workers,
  queues, schedulers, webhooks, or live spend/cost fixes.
---

# Backend Production Seams & Live Runtime Guardrails

Apply these engineering checks whenever modifying backend services, databases, migrations, queues, scheduled jobs, webhooks, or cost controls.

## 1. Live Runtime Verification & Seam Guardrails

Unit tests, mocks, and `/healthz` checks prove code compiles and boots - never that live queues, spend, or real-data state behave correctly:

1. **Verify live execution post-deploy:** Do not declare a backend, worker, or cost fix verified on unit tests and `/healthz` alone. Query the live job queue, scheduler, and usage counters on real data (grouped by job kind, `triggerSource`/payload cause, actual `run_at - created_at` scheduling delay, and remaining backlog) and confirm zero runaway loops or unexpected spend.
2. **Diagnose by trigger & backlog first:** When investigating high spend, job volume, or latency, never assume a single cause from aggregate counts. Group live executions by trigger source and inspect unprocessed or historical backlogs before proposing or coding a fix.
3. **Cross-seam tests & loop caps:** Whenever code touches imports, merges, backfills, migrations, or background workers, add at least one integration test combining historical or migrated state with a live event. Bound every self-chaining continuation or retry loop with a hard depth or rate cap so real-world backlogs cannot spin in an unbounded paid loop.
4. **Pause and budget gates defer (never silently complete, never block `$0` archival):** Outbound kill switches and send gates block external sends and paid auto-drafting only - never `$0` raw event or media archival or read-only sync and consolidation. When any background or scheduled job hits a budget or rate pause, reschedule or defer it back to `queued` without incrementing retry attempts or burning daily cron slots - never `return` normally and mark unexecuted work `completed`.
5. **Bounded catch-up windows + post-enqueue watermarks:** Never trigger daily or scheduled jobs on exact-minute equality (`hhmm === "03:15"`), which misses the day across a 60-second deploy or restart. Use a bounded catch-up window paired with a transactional once-per-slot guard, and advance in-memory watermarks only after `enqueue` succeeds.

## 2. End-to-End Pipeline & Dead-Code Discipline

1. **No write-only state:** Whenever a feature writes a reviewable or actionable status to the database (for example open commitments, pending reviews, or conflict states), ship the full loop in the same slice - DB helper, API endpoint, UI control, and error rollback - before marking the work complete.
2. **Filter in SQL before `LIMIT`:** Never apply `LIMIT N` on an unfiltered query and drop ineligible rows in application code (or let one backlog status crowd out another). Push eligibility and compartment predicates into SQL or use bounded per-category queries.
3. **Atomic state updates & CAS guards:** Merge shared JSONB columns atomically in SQL (`jsonb || ...`), guard background overwrites against concurrent human edits with compare-and-swap predicates, and buffer or replay newer real-time events across in-flight snapshot refreshes.
4. **Delete replaced code in the same commit:** When superseding a module, helper, or RPC stub, grep for references and remove dead legacy files and duplicate implementations in the same commit rather than leaving dormant copies behind.
5. **Backfill pre-existing rows on `SET DEFAULT` migrations:** `ALTER TABLE ... ALTER COLUMN ... SET DEFAULT` never updates pre-existing rows. Include an idempotent `UPDATE` backfill for pre-existing rows (preserving explicit user-audited overrides) in the same migration.
6. **No dead-click lookalike pills:** Never style a non-interactive `<span>` identically to adjacent clickable `<button>` pills or chips. Wire toggleable badges as accessible `<button>` controls or visually separate read-only status indicators from controls.
