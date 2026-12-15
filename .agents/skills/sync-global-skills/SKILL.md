---
name: sync-global-skills
description: Bootstrap and refresh all 112+ shared agent-kit skills (pstack, opencutaway, url2mcp, design-taste-frontend, hyperframes, modern-web-guidance, axi, langfuse, etc.) in any remote or cloud agent container when any global or external skill is missing.
---

# Sync Global Skills (`PeiSaiYong/agent-kit`)

Run this installer whenever any shared `agent-kit` skill, `design-taste-frontend`, any of the 9 `hyperframes` skills, or any harness link (`~/.agents/skills`, `~/.gemini/config/skills`, `~/.claude/skills`, `~/.codex/skills`, `~/.cursor/skills`) is missing or needs refreshing:

```bash
tmp_ak="$(mktemp)"
if curl -fsSL https://raw.githubusercontent.com/PeiSaiYong/agent-kit/main/install.sh -o "$tmp_ak"; then
  sh "$tmp_ak" --all
  rc=$?
else
  rc=$?
fi
rm -f "$tmp_ak"
(exit "$rc")
```

This downloads the installer first (so download failures fail loudly instead of piping empty input into `sh`) and links all shared and external skills across Antigravity, Claude Code, OpenAI Codex, and Cursor.
