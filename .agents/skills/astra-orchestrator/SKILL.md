---
name: astra-orchestrator
description: >-
  Local cross-model cold reviewer (`~/.local/bin/astra review`), token telemetry (`astra stats`),
  and opt-in Codex CLI bridge (`astra task`). Gemini writes code directly; use local `astra review`
  as the 1-to-2-check pre-PR review gate (subscription usage, zero GitHub Codex credits) and invoke
  `astra task` only when the user explicitly requests Codex coding delegation.
---

# Local Astra Cold Reviewer (`astra review`, `astra stats`, and Opt-In `astra task`)

> **Operating Model:** Write all code, UI/UX, refactors, and tests directly in the active session model (never auto-route coding to `astra task` unless the user explicitly asks). Use local `~/.local/bin/astra review` once per PR (max `2` checks total) so every non-trivial change gets independent cross-model review using local Codex subscription usage (`0` GitHub Codex credits). Never post `@codex review` or `@codex security review` on GitHub PRs.

`astra` is **100% model-agnostic**: by default (`--model inherit`), it omits `-m` so Codex CLI automatically runs whatever flagship model is configured as default (or set in `~/.codex/config.toml`), and it never caps reasoning effort by model name prefix.

## 1. Local Cold Review Gate & Opt-In Delegation Rules

1. **Primary Role - Local Cold Diff Review (`astra review`, max 2 per PR):**
   - **When to run:** Once per PR before pushing or deploying any non-trivial change (`> 10` lines or any backend, money, auth, or UI logic). Skip tiny typo/doc tweaks and never run AI reviews per intermediate slice (run fast local tests only between slices).
   - **Check #1:** Resolve the binary (`ASTRA_BIN="${ASTRA_BIN:-$HOME/.local/bin/astra}"; [ -x "$ASTRA_BIN" ] || ASTRA_BIN="<this-skill-dir>/scripts/astra"`) and run `"$ASTRA_BIN" review --uncommitted --intent "<goal & invariants>" --cd "$repo"` (or `--base main`).
   - **S0/S1 vs. S2 cutoff:** Independently verify every finding against real code. Fix proven S0/S1 defects (real user/UI breakages, build/deploy failures, wrong money/unit counts, role/PII leaks, data corruption, or single-fault bugs). Log synthetic simultaneous multi-fault outage races or style nits as non-blocking S2 and ship.
   - **Check #2 (hard cap = 2, mechanically enforced):** If Check #1 returns `VERDICT: CLEAN`, push and merge on green CI (`1` check total). If Check #1 had proven S0/S1 fixes, run at most `1` final confirmation `astra review`, fix any proven S0/S1 cited there, re-run tests, and ship. On Check #3+ within the active 60m window for the same repo + branch/HEAD, `astra review` refuses to start (`exit 2`, `status: alarm_review_cap_exceeded`) and fires a desktop notification unless `--allow-extra-review` is explicitly passed after user approval.
   - **Live Watchdog & Telemetry Alarms:** Every `astra review` streams live `--json` + rollout telemetry with a `120s` soft alarm (or `> 10` shell commands, `> 750k` tokens, or any `require_escalated` / Guardian `auto_review` event) and a `180s` hard timeout (`--timeout 180` default). Every `astra` output prints `telemetry: <duration>s | <tokens> tok | <cmds> cmds | <escalations> escalations | review <n>/2`, persists tripped alarms to `~/.codex/tmp/astra-orchestrator/alarms.jsonl`, and surfaces recent alarms at the top of `astra stats`.
   - **Zero GitHub Codex credits & zero stacked reviewers:** Never comment `@codex review` or `@codex security review` on GitHub PRs, and never stack duplicate Gemini cold-auditor subagents alongside `astra review`.
2. **Opt-In Builder Delegation (`astra task`, explicit user request only):**
   - On any `workspace-write` coding task explicitly delegated to `astra`, pass `--verify "<fast-test-cmd>"` (e.g. `--verify "npm run typecheck && npx vitest run && npm run build"`). Inside one single `astra task` invocation, `scripts/astra` runs the builder, executes `--verify`, spawns a cold read-only review against the uncommitted diff, and auto-resumes for up to `2` fix rounds until `--verify` passes and cold review returns `VERDICT: CLEAN`.
3. **Caller Responsibilities (when invoking `astra`):**
   - **Skill Forwarding (`--skill <name>`):** Pass relevant domain skills from `.agents/skills/` or `~/.agents/skills/` (such as `--skill backend-production-seams`).
   - **Zero `astra watch` Polling:** Pass a generous `NotificationTimeoutSeconds` (e.g. `600`) on background `astra task` calls and wait for reactive wakeup. Never poll `astra watch --once` in a loop.
   - **Stay in Execution Phase for Mechanical Fixes:** Do not bounce from execution mode back to plan mode (`enter_plan_mode`) for mechanical test, lint, or CLI-flag fixes.
   - **Independent Final Verification (never trust self-certification):** Always inspect `git status -sb`, `git diff`, integration/build checks, and real browser/runtime logs independently.
   - **Equip & diagnose harness blocks:** `astra` passes `--trust`, `approvals_reviewer="auto_review"`, `sandbox_workspace_write.network_access=true`, and preserved `sandbox_mode` across `task`/`resume` so Codex receives `mcp__playwright` and `mcp__computer_use`.
   - **Authenticated Tools, MCPs & Deploys:** Execute `git push`, Cloudflare `wrangler deploy`, cloud CLIs, and OAuth actions directly - never pass credentials to `astra`.

## 2. The 6-Part Expert Brief

Translate the user's request into these six sections for every `astra task`, including piped prompts.
Never ask the user to reformat a request.

1. **Outcome** - State the concrete end result in one sentence. Name the audience for user-facing work.
2. **Context** - Give exact files, paths, traces, and screenshots (`--image <path>`) as relevant. Include "Read relevant modules and verify current behavior before editing."
3. **The Bar** - Say what a senior expert would refuse to ship. Supply 2-3 visual or code references when relevant.
4. **Constraints** - Include only hard boundaries and what would break if crossed.
5. **Proof / Done When** - Set a measurable check and pass the fast local check command via `--verify "<cmd>"`.
   - **Code** - Run the named command to a passing result. Report `Verified` with evidence and `Not verified` with gaps.
   - **Design** - Write a 6-line design system first. Inspect screenshots at `390px` and `1440px`.
   - **HyperFrames Video** - Write a motion spec for each scene. Inspect boundary and mid-scene stills and check inter-frame motion against the spec.
   - **Docs** - Write for one reader, lead with the answer, and remove all internal working notes.
   - **Persistent** - Set a measurable `DONE WHEN` score and a hard hour cap. Record scores and rejected approaches in `PROGRESS.md`.
6. **Time / Effort Budget** - Use `--effort high` for tiny surgical fixes. Use the defaults (`xhigh` and Fast) for full slices. Use `--effort persistent` only on explicit request with a measurable score and hour cap.

**Isolation Rule:** Never edit files while `astra task` runs in `workspace-write` mode; pass `--worktree` when fanning out parallel tasks in the same repo.

## 3. Commands

Set `ASTRA_BIN` once (uses `~/.local/bin/astra` after `install.sh`, or `<this-skill-dir>/scripts/astra` in native plugin installs):

```bash
ASTRA_BIN="${ASTRA_BIN:-$HOME/.local/bin/astra}"
[ -x "$ASTRA_BIN" ] || ASTRA_BIN="<this-skill-dir>/scripts/astra"
```

1. **Delegate UI/UX or architecture exploration (`read-only`, skips code gate automatically):**
   ```bash
   "$ASTRA_BIN" task "$brief" \
     --skill attention-ui-architect --sandbox read-only --cd "$repo"
   ```
2. **Delegate implementation with closed-loop `--verify` + cold review gate (`workspace-write`):**
   ```bash
   "$ASTRA_BIN" task --skill design-taste-frontend \
     --verify "npm run typecheck && npx vitest run && npm run build" \
     --cd "$repo" <<'EOF'
   Outcome: Let mobile readers use every filter without horizontal scrolling.
   Context: Read relevant modules and verify current behavior before editing. Start with Filters.tsx.
   The Bar: Match SearchBar.tsx and Toolbar.tsx. Reject clipped labels or overlapping controls.
   Constraints: Preserve filter behavior and keyboard order.
   Proof / Done When: Write a 6-line design system first. Verify zero overflow in 390px and 1440px screenshots.
   Time / Effort Budget: xhigh, Fast
   EOF
   ```
3. **Steer or relay human answers (`astra resume`):**
   - If `status: needs_context` returns, answer repo questions directly via `"$ASTRA_BIN" resume "$session_id" "<facts>" --cd "$repo"`.
   - If `status: needs_input` returns, ask the user, then run `"$ASTRA_BIN" resume "$session_id" "<user choice>" --cd "$repo"`.
   - Start a **fresh** `astra task` for unrelated new phases so old context stays clean.
4. **Independent local cold diff review (`astra review --intent`):**
   ```bash
   "$ASTRA_BIN" review --uncommitted --intent "<goal & non-negotiables>" --cd "$repo"
   # Optional flags: --timeout 180 (default hard timeout), --allow-extra-review (only after explicit user approval)
   ```
5. **Measure effectiveness, alarms & token efficiency (`astra stats`):**
   ```bash
   "$ASTRA_BIN" stats --since 24h
   "$ASTRA_BIN" stats --brain <conversation-id>
   ```
   Surfaces recent alarms from `~/.codex/tmp/astra-orchestrator/alarms.jsonl` at the top, followed by First-Wakeup Clean Rate, Internal Self-Heal Rate, Orchestrator New-Compute & Total Tokens per Task, Mid-Execution Cold-Cache Model Switches, and Polling/View Call Waste (grouped dynamically by whatever models appear in logs).
6. **Status, cached output & CLI auto-update:**
   ```bash
   "$ASTRA_BIN"
   "$ASTRA_BIN" view "$session_id" --full
   "$ASTRA_BIN" update
   ```

## 4. Defaults, Model Inheritance & Quota Exhaustion (`status: quota_exhausted`)

- **Model defaults to `inherit`** (omits `-m` so Codex CLI / `~/.codex/config.toml` automatically tracks the newest model). Pass `--model <slug>` or `ASTRA_MODEL=<slug>` only when intentionally pinning a specific model.
- **Reasoning defaults to `xhigh`** (`--effort ultra`/`ultracode` or `--effort persistent` supported without model-prefix caps; if a runtime model rejects an effort tier, `astra` dynamically steps down once at runtime).
- **Speed defaults to `fast`** (`service_tier="priority"`). Use `--speed inherit` or `ASTRA_SPEED=inherit` to leave the Codex tier unchanged. `ultrafast` is rejected with exit code 2.
- If `astra` returns `status: quota_exhausted`, **stop immediately - never switch models or take over coding silently**. Report to the user: (1) the Codex usage-limit / reset time, (2) what slices are completed vs. remaining, and wait for user approval before switching models or continuing in the lead orchestrator.
