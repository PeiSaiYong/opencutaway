---
name: url2mcp
description: Use when querying live public data from Y Combinator, Ollama, Astral docs (uv/ruff/ty), Arena AI leaderboards, US Federal Register, or compiling any public HTTPS site into a verified Remote MCP server.
---

# URL2MCP - Agent CLI & Remote MCP Skill

Compile public HTTPS websites into verified Streamable HTTP Remote MCP servers and query them via TOON.

## Commands

Run directly from the `url2mcp` repository root, or bootstrap a lightweight checkout first when running outside the repository (set `URL2MCP_URL` to the deployed Worker URL):

```bash
if [ -f ./bin/url2mcp.mjs ]; then URL2MCP_DIR="."; else URL2MCP_DIR="${URL2MCP_DIR:-/tmp/url2mcp}"; fi
{ [ -f "$URL2MCP_DIR/bin/url2mcp.mjs" ] || git clone --depth 1 https://github.com/PeiSaiYong/url2mcp.git "$URL2MCP_DIR"; } &&
[ -f "$URL2MCP_DIR/bin/url2mcp.mjs" ] &&
{ [ -d "$URL2MCP_DIR/node_modules/@toon-format/toon" ] || npm --prefix "$URL2MCP_DIR" ci --ignore-scripts; }
```

- `node "${URL2MCP_DIR:-.}/bin/url2mcp.mjs"` - Show live verified servers in TOON format.
- `node "${URL2MCP_DIR:-.}/bin/url2mcp.mjs" list [--limit <n>] [--fields <csv>]` - List compiled MCP servers.
- `node "${URL2MCP_DIR:-.}/bin/url2mcp.mjs" view <slug> [--full]` - Inspect tools, Alexandria bindings, and generated `SKILL.md`.
- `node "${URL2MCP_DIR:-.}/bin/url2mcp.mjs" call <slug> <tool> [--arg key=value ...] [--full]` - Call any verified MCP tool.
- `node "${URL2MCP_DIR:-.}/bin/url2mcp.mjs" compile <https://url> [--slug <slug>] [--api-key <fc-...>]` - Compile any public HTTPS site into a verified Remote MCP server.
- `node "${URL2MCP_DIR:-.}/bin/url2mcp.mjs" telemetry` - Audit Firecrawl credit usage by trigger source and drift queue backlog.

## Verified Built-In Presets

- `ycombinator` (`search_yc_companies`, `get_yc_company_profile`, `list_yc_company_jobs`)
- `ollama` (`search_ollama_models`, `get_ollama_model_spec`, `list_ollama_quantization_tags`)
- `astral` (`lookup_uv_cli_command`, `search_astral_docs`, `get_astral_guide`)
- `arena` (`get_arena_leaderboard`, `compare_arena_models`, `list_arena_new_releases`)
- `federal-register` (`search_federal_documents`, `get_federal_document_detail`, `list_open_comment_rules` - Alexandria-bound)

## Safety & Output Rules

- Output defaults to TOON on stdout (pass `--json` for raw JSON).
- Read-only public routes only; never bypass login walls, private networks, or CAPTCHAs.
