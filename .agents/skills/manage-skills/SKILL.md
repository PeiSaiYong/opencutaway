---
name: manage-skills
description: Install, audit, update, or delete shared agent skills across all apps and remote containers whenever the user pastes a GitHub/skills.sh/SKILL.md URL or asks to add, check, update, or remove skills.
---

# Manage Shared Skills Across All Apps (`ak-skill`)

Install, audit, update, and remove shared agent skills from any GitHub or skill URL across all local and remote harnesses.

Whenever the user gives you a skill URL (`https://github.com/...`, `owner/repo`, `https://skills.sh/...`, or a raw `SKILL.md` link) in **any** app or remote agent, use `ak-skill` instead of copying files only into a local folder - `ak-skill` syncs the skill into `PeiSaiYong/agent-kit`, links all 4 local harnesses, bumps plugin versions, and pushes to GitHub so every remote agent and app receives it.

## Bootstrap (if `~/.agent-kit` is not yet present in a fresh container)

```bash
if [ ! -f "$HOME/.agent-kit/scripts/ak-skill.mjs" ]; then
  tmp_ak="$(mktemp)"
  if curl -fsSL https://raw.githubusercontent.com/PeiSaiYong/agent-kit/main/install.sh -o "$tmp_ak"; then
    sh "$tmp_ak" --all --best-effort; rc=$?
  else
    rc=$?
  fi
  rm -f "$tmp_ak"
  (exit "$rc")
fi
```

## Commands

- `node "$HOME/.agent-kit/scripts/ak-skill.mjs"` - Show live installed custom and external skills in TOON format.
- `node "$HOME/.agent-kit/scripts/ak-skill.mjs" add <url-or-owner/repo> [--skill <name>] [--name <install-name>] --push [--sync-repos]` - Install a new skill from any URL, link all 4 harnesses, bump plugin manifests, push to `PeiSaiYong/agent-kit`, and optionally sync registered Git repos.
- `node "$HOME/.agent-kit/scripts/ak-skill.mjs" check [--skill <name>]` - Check all tracked skills against live upstream GitHub commits.
- `node "$HOME/.agent-kit/scripts/ak-skill.mjs" update [<name-or-url> | --all] [--force] --push [--sync-repos] [--sync-cloud]` - Pull newer upstream skill releases (automatically grouping sibling skills like `taste-skill` + `taste-copywriting` + `design-taste-frontend`), push to `PeiSaiYong/agent-kit`, and optionally publish updated Personal Plugins to OpenAI Codex Cloud.
- `node "$HOME/.agent-kit/scripts/ak-skill.mjs" sync-cloud [taste-skill | my-skills | --all] [--dry-run]` - Package and publish Personal Plugins (`Taste Skill` and/or `My Skills`) to OpenAI Codex Cloud.
- `node "$HOME/.agent-kit/scripts/ak-skill.mjs" remove <name>... --push [--sync-repos]` - Delete outdated or unwanted skills from `agent-kit` and all 5 local harness directories.
- `node "$HOME/.agent-kit/scripts/ak-skill.mjs" sync-repos [<repo-path>...] [--skills <csv>] [--dry-run]` - Unify `.agents/skills`, `.claude/skills -> ../.agents/skills`, and legacy `.agent/skills` across Git repos while preserving unmanaged repo-specific skills.
- `node "$HOME/.agent-kit/scripts/ak-skill.mjs" view <name> [--full]` - Inspect one skill and its `SKILL.md`.

## Rules

- Pass `--push` by default so GitHub (`PeiSaiYong/agent-kit`) stays the single source of truth across every laptop and cloud container (use `--no-push` only in unauthenticated sandboxes or dry tests).
- Skills larger than 4 MB (like `design-taste-frontend`) are automatically registered in `external-skills.json` so `install.sh` sparse-clones them on every container without bloating git. `taste-skill` is bundled lightweight without its heavy `assets/` pack and hydrates assets on demand via `scripts/hydrate-assets.mjs`.
- `sync-repos` tracks managed shared skills in `<canonical-skills-dir>/.agent-kit-managed.json` and never overwrites or deletes unmanaged repo-specific skills.
- Always confirm with the user before running `remove` on existing skills unless they explicitly named the skills to delete.
