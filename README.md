# OpenCutaway

**Paste any link to X-ray how it works in 3D - every part is backed by a real source quote, or it refuses to render.**

OpenCutaway compiles live primary-source evidence from Firecrawl, Alexandria, and UniProtKB/Swiss-Prot into interactive Three.js 3D exploded cutaways where **every shell, nested core, and connector is schema-locked to a verbatim `https://` source receipt**.
Drag **Explode Layers (`Together` <-> `Apart`)** to pull overlapping parts cleanly into zero-overlap 3D space with closed-cap split shells (`cutInTwo`), toggle **Cutaway Plane** or **Labels**, and click any 3D solid or floating CAD callout to inspect its verbatim quote and primary link.

---

## 10-Second Keyless Quickstart

No signup, no API key, and zero npm dependencies required (Node.js 20+):

```bash
# Scrape and compile any public GitHub repo or docs URL into a receipt-pinned cutaway (0 credits)
npx --yes github:PeiSaiYong/opencutaway https://github.com/firecrawl/firecrawl

# Compile any human protein live from UniProtKB/Swiss-Prot (0 credits, 0 API keys)
npx --yes github:PeiSaiYong/opencutaway BRCA1
npx --yes github:PeiSaiYong/opencutaway protein:EGFR --json

# Inspect bundled Alexandria & UniProt showcase presets
npx --yes github:PeiSaiYong/opencutaway --preset nvda
npx --yes github:PeiSaiYong/opencutaway --preset tp53 --out ./tp53-scene.json

# Compile structured Fiscal.ai company segment JSON captured via the Agent Skill
npx --yes github:PeiSaiYong/opencutaway --fiscal-json ./company-segments.json --json
```

Run the interactive 3D CAD Studio locally:

```bash
git clone https://github.com/PeiSaiYong/opencutaway.git
cd opencutaway
npm start
# Open http://127.0.0.1:8788 in Chrome or Safari
```

---

## Architecture Flow

Every target passes through an SSRF-guarded grounding pipeline, a strict anti-hallucination schema validator (`src/schema.mjs`), and a deterministic stage-computed 3D explosion solver (`public/explode-solver.mjs`) before rendering.
Any solid missing a matching `https://` receipt and verbatim quote is rejected hard before a single mesh appears.

```mermaid
flowchart LR
    Target["User Target (URL / Protein / Fiscal JSON)"] --> Guard["SSRF Guard & Mode Classifier"]
    Guard -->|"Public URL (0 credits)"| Scrape["Firecrawl Keyless /v2/scrape"]
    Guard -->|"Live Protein (0 credits)"| UniProt["UniProtKB/Swiss-Prot REST API"]
    Guard -->|"Structured Segments"| Fiscal["Alexandria Fiscal.ai / --fiscal-json"]
    Scrape --> Compiler["Deterministic Cutaway Compiler"]
    UniProt --> Compiler
    Fiscal --> Compiler
    Compiler --> Validator["validateCutawayScene (Zero Uncited Solids)"]
    Validator -->|"CutawayScene v1.0 JSON"| Solver["Closed-Cap cutInTwo + Zero-Overlap Explode Solver"]
    Solver --> Studio["Three.js 3D CAD Studio + Callout Leader Lines + Receipt Drawer"]
    Validator -->|"--json / Table"| CLI["CLI & Agent Pipelines"]
```

---

## Three Verified Showcase Modes

| Mode | Preset | Live Primary Sources | Cutaway Highlights |
| :--- | :--- | :--- | :--- |
| **Repository** (`repo`) | `firecrawl-repo` | Firecrawl `/v2/scrape` README + Alexandria `github-com/repositories/repo` (`220,338` stars, `11,619` forks, TypeScript, AGPL-3.0) | 5 stacked layers with translucent `clippable` shells wrapping `/v2/scrape`, `/v2/search`, MCP CLI ring, `/interact` sandbox, `/v2/crawl` queue, parser, and Alexandria router cores. |
| **Financials** (`ticker`) | `nvda` | Alexandria `fiscal-ai/company/profile` + `company/segments-and-kpis` (`NASDAQ_NVDA`, FY2026 `$215.94B` vs FY2025 `$130.50B`, SEC CIK `0001045810`) | Dominant emerald Data Center outer shell (`$193.74B`, `89.7%`, `+68.2%` YoY) slicing open to reveal nested **Hyperscale** (`$123.78B`, `57.3%`) and **AI Clouds, Industrial & Enterprise** (`$69.96B`, `32.4%`) cores under Gaming, ProViz, Automotive, and OEM slabs. |
| **Biomedical** (`protein`) | `tp53` | `firecrawl_research_lookup_protein` / UniProtKB/Swiss-Prot `P04637` (`P53_HUMAN`, release `2026_04`, CC BY 4.0) | Nested translucent Plasma Membrane (`GO:0005737`) and Nuclear Envelope (`GO:0005634`) shells exposing Chromatin, PML Body/Nucleolus, Mitochondrion Matrix (oxidative-stress translocation), ER, Centrosome, and a dashed-warning **Isoform 1-4 Ring** explicitly flagging `"No evidence tag"` (`unverified`). |

---

## Install as an Agent Skill

### Portable CLI Install (`skills.sh` / Coding Agents)

Add OpenCutaway's grounding workflow and `CutawayScene` schema contract to Claude Code, Antigravity, Cursor, Codex, or OpenCode:

```bash
npx skills add PeiSaiYong/opencutaway
```

### 1-Command Team Import via `firecrawl_save_skill`

Save [`SKILL.md`](./SKILL.md) directly into your team's Firecrawl skill library using Firecrawl MCP's `firecrawl_save_skill` tool (`name`, `description`, `body`) so every teammate's agent can compile receipt-pinned 3D cutaways on demand:

```json
{
  "tool": "firecrawl_save_skill",
  "arguments": {
    "name": "opencutaway",
    "description": "Compile zero-hallucination, receipt-pinned 3D exploded cutaway scenes (CutawayScene v1.0) from Firecrawl keyless /v2/scrape, Alexandria GitHub/Fiscal.ai, and UniProt protein lookups.",
    "body": "---\nname: opencutaway\ndescription: Generate receipt-pinned CutawayScene v1.0 JSON for repos, financials, and proteins.\n---\n\n# OpenCutaway Agent Skill\n\n1. Ground targets first via keyless POST https://api.firecrawl.dev/v2/scrape, @[GitHub · Repo](alexandria:github-com/repositories/repo), @[Fiscal.ai · Company profile](alexandria:fiscal-ai/company/profile), @[Fiscal.ai · Segments and KPIs](alexandria:fiscal-ai/company/segments-and-kpis), or firecrawl_research_lookup_protein.\n2. Emit CutawayScene v1.0 JSON where every solid.receiptId exists in receipts with matching evidenceTier, strict ISO-8601 observedAt, https:// primary sourceUrl, and contiguous verbatimQuote copied directly from live tool output.\n3. Separate Experimental/Verified solids from No evidence tag (unverified) notes, and validate with src/schema.mjs before rendering."
  }
}
```

---

## Firecrawl Credit Cost & Live Source Breakdown

OpenCutaway never embeds server-side API keys and never bills hidden background retries.

| Workflow | Provider / Endpoint | Credit Cost | Auth / Input |
| :--- | :--- | :--- | :--- |
| Public GitHub repo or docs URL (web studio & CLI) | `POST https://api.firecrawl.dev/v2/scrape` (Keyless) + public GitHub repo metadata | **0 credits** (Firecrawl Keyless tier; subject to published per-IP daily rate limits) | None (`X-Firecrawl-Key` optional fallback only if keyless hits rate limits) |
| Live protein cellular cutaway (`BRCA1`, `P00533`, `protein:EGFR`) | Public UniProtKB/Swiss-Prot REST API (`rest.uniprot.org`, CC BY 4.0) | **0 credits** | None |
| Bundled showcase presets (`firecrawl-repo`, `nvda`, `tp53`) | Static validated JSON (`public/presets/*.json`) | **0 credits** | None |
| Custom public company segments (`AAPL`, `ASML`, etc.) | Agent Skill + Alexandria `fiscal-ai/company/profile` (30) + `segments-and-kpis` (30), compiled via `POST /api/cutaway` (`segmentsPayload`) or `opencutaway --fiscal-json` | **60 Firecrawl credits** via Alexandria MCP | Firecrawl MCP / Agent Skill |
| Agent-side Firecrawl protein / GitHub Alexandria lookups | `firecrawl_research_lookup_protein` (1) / `alexandria:github-com/repositories/repo` (5) | **1-5 Firecrawl credits** via MCP | Firecrawl MCP / Agent Skill |

When entering a Firecrawl API key in the web studio's optional drawer, keyless `0`-credit `/v2/scrape` still runs first and the session key is only used as a transient fallback (`X-Firecrawl-Key` in tab memory only; never written to `localStorage` or server logs).

---

## API & Deployment (Cloudflare Workers)

OpenCutaway ships as a zero-dependency Node.js CLI/server plus a Cloudflare Worker (`wrangler.jsonc`):

- `GET /api/health` - Service health status (`{ ok: true, service: "opencutaway", version: "0.2.0" }`).
- `GET /api/presets` - List bundled verified presets (`firecrawl-repo`, `nvda`, `tp53`).
- `GET /api/presets/:id` - Fetch a validated `CutawayScene` JSON preset.
- `POST /api/cutaway` - Compile public `https://` URLs via keyless Firecrawl `/v2/scrape`, live proteins (`BRCA1`, `protein:EGFR`, `P00533`) via UniProtKB REST, structured Fiscal.ai `{ target, profile, segmentsPayload }` JSON, or bundled presets.

Need full interactive visual storytelling and spatial drawing canvases beyond cutaways?
Explore [AeroStage](https://stage.aero-lab.ai/draw).

Run the unit test suite locally:

```bash
npm test
```

Deploy to Cloudflare Workers:

```bash
npx wrangler deploy
```

---

## Attribution & Licenses

- **OpenCutaway source code:** Licensed under the [MIT License](https://opensource.org/license/mit).
- **Three.js (`public/vendor/three-0.187.0.min.js`):** Bundled under the MIT License (Copyright Three.js Authors).
- **Protein data (`public/presets/tp53.json`):** Protein data from UniProtKB/Swiss-Prot release `2026_04` (`https://www.uniprot.org/uniprotkb/P04637/entry`), Copyright UniProt Consortium (`https://www.uniprot.org`), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Selected fields, reformatted; no warranty (see `https://www.uniprot.org/help/license`).
- **Financial & Repository presets:** Grounded in live Firecrawl `/v2/scrape`, Alexandria `github-com/repositories/repo`, and Alexandria `fiscal-ai` SEC EDGAR CIK `0001045810` data captures.

Explore interactive spatial canvases at **[AeroStage (stage.aero-lab.ai/draw)](https://stage.aero-lab.ai/draw)**.
