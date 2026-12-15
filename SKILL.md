---
name: opencutaway
description: Generate zero-hallucination, receipt-pinned 3D exploded cutaway diagrams (CutawayScene v1.0 JSON) for GitHub repositories, documentation URLs, public company financial segments, and human proteins using Firecrawl keyless /v2/scrape, Alexandria data providers, and UniProt protein lookup.
---

# OpenCutaway Agent Skill

OpenCutaway turns live primary-source evidence into interactive, receipt-pinned 3D exploded cutaway assemblies.
Every 3D shell, core, slab, and connector must link to a verified source receipt containing an `https://` primary URL and a verbatim quote extracted from live tool output.

Install this portable skill in any compatible coding agent with:

```bash
npx skills add PeiSaiYong/opencutaway
```

## Supported Cutaway Modes & Grounding Tools

Choose the grounding path that matches the user's target before designing any 3D geometry.

### 1. GitHub Repositories & Public Documentation URLs (`mode: "repo"` or `"url"`)

- **Keyless primary scrape (0 credits on Firecrawl Keyless tier; subject to published per-IP daily rate limits):** Call `POST https://api.firecrawl.dev/v2/scrape` with `{ "url": "<public-https-url>", "formats": ["markdown"], "onlyMainContent": true }`.
- **Optional structured repository telemetry (5 credits):** Call `@[GitHub · Repo](alexandria:github-com/repositories/repo)` with `{ "repo": "owner/name" }` to retrieve exact star count, fork count, primary language, SPDX license, and last push timestamp without scraping HTML badges.
- **SSRF safety rule:** Never fetch non-`https://` URLs, embedded credentials, `localhost`, `*.local`, `*.internal`, IPv6 literals, or private/link-local IPv4 ranges (`127.*`, `10.*`, `172.16-31.*`, `192.168.*`, `169.254.*`, `0.*`).

### 2. Public Company Financials & Revenue Segments (`mode: "ticker"`)

- **Company identity & CIK (30 credits):** Call `@[Fiscal.ai · Company profile](alexandria:fiscal-ai/company/profile)` to verify the legal name, CEO, market capitalization, reporting currency, and SEC CIK.
- **Audited segment breakdown (30 credits; 60 credits combined with Company profile):** Call `@[Fiscal.ai · Segments and KPIs](alexandria:fiscal-ai/company/segments-and-kpis)` to read the latest annual `metricsValues` and `segmentGroups`.
- **Nested rollup geometry rule:** Whenever a segment has `isRollup: true` with child `rollupMetrics` (for example, NVIDIA Data Center `3_KPIS_47370` wrapping Hyperscale `3_KPIS_22395` and AI Clouds, Industrial, & Enterprise `3_KPIS_41276`), model the rollup as a translucent `clippable: true` outer `shell` enclosing proportionally sized `clippable: false` inner `core` cylinders with `localExplodeOffset`.
- **Primary citation rule:** Pin top-level annual Form 10-K segments to SEC EDGAR (`https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=<10-digit-CIK>&type=10-K`) and restated or subsequent-release segment taxonomy sub-breakdowns to the general SEC EDGAR company filings page (`https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=<10-digit-CIK>`) or the originating earnings release URL. Format every financial `verbatimQuote` strictly from the raw structured Fiscal.ai fields without editorial prose.

### 3. Biomedical Proteins & Subcellular Cutaways (`mode: "protein"`)

- **Protein localization & GO evidence (1 credit):** Call `firecrawl_research_lookup_protein` for the gene symbol or UniProt accession (for example, `TP53` -> `P04637`, `P53_HUMAN`).
- **Nested cell geometry rule:** Model the outer plasma membrane/cytoplasm (`GO:0005737`) and nuclear envelope (`GO:0005634`) as translucent `clippable: true` `ball` shells so activating the cutaway plane slices open both membranes to reveal `clippable: false` organelles inside (chromatin/nucleoplasm, PML bodies, mitochondrion matrix, endoplasmic reticulum, centrosome).
- **Honest evidence separation rule:** Tag curated `Experimental` entries with `evidenceTier: "experimental"` and exact PubMed IDs (`pmid:...`) plus GO terms.
  Tag statements marked `No evidence tag` (such as untagged isoform cytoplasmic notes) strictly as `evidenceTier: "unverified"` and quote `"No evidence tag"` verbatim so downstream viewers render them with distinct dashed/warning treatment.
- **Attribution rule:** Preserve UniProtKB/Swiss-Prot release metadata and CC BY 4.0 attribution (`https://www.uniprot.org/uniprotkb/<ACCESSION>/entry`).

## Hard Anti-Hallucination Invariant (`CutawayScene` v1.0)

Every generated JSON payload MUST pass `validateCutawayScene` (`src/schema.mjs`) before rendering or saving:

1. `schemaVersion` MUST equal `"1.0"`, and `mode` MUST be one of `"repo"`, `"url"`, `"ticker"`, or `"protein"`.
2. `groups` MUST contain `1..16` items with unique `id` values and finite 3-tuple `explodeOffset` vectors.
3. `solids` MUST contain `1..64` items with unique `id` values, valid `groupId`, `kind` in `["box", "cyl", "ball", "ring", "tube"]`, `role` in `["shell", "core", "layer", "connector"]`, `evidenceTier` in `["verified", "experimental", "unverified"]`, `position` coordinates in `[-25, 25]`, `size` dimensions in `[0.08, 20]`, `opacity` in `[0.12, 1.0]`, 6-digit hex `color` (`#RRGGBB`), and boolean `clippable`.
4. **Zero uncited solids:** Every `solid.receiptId` MUST exist as a key in `receipts`, with `receipts[key].id === key`.
5. **Primary-source receipts:** Every receipt MUST include a `sourceUrl` starting with `https://`, a non-empty `verbatimQuote` (`<= 600` characters) copied directly from live tool output, a `metrics` array (`0..8` `{ label, value }` pairs), a valid `evidenceTier`, and an ISO `observedAt` timestamp.
6. **Never fabricate numbers, endpoints, PMIDs, or quotes:** If a requested attribute is missing from the live capture, omit the solid or mark an explicitly untagged statement as `unverified`.

## 3D Cutaway & Explode Craft Guidelines

- Author every scene **truly assembled at `0%` ("Together")**: stack layers with flush hairline seams (`0.04-0.05` gap) and seat inner cores cleanly inside enclosing `clippable: true` shells with zero sibling intersections.
- The 3D stage (`public/explode-solver.mjs`) automatically slices `clippable: true` outer `box` and `ball` shells via closed-cap `cutInTwo` and computes zero-overlap `100%` ("Apart") displacements from exact rotated `Box3` bounds (`setApart` axial tier spacing, retracted back-shells, forward `+Z` core extraction, radial organelle spread, and pairwise AABB clearance).
- Always keep `localExplodeOffset` forward (`+Z`) rather than alternating `-Z`, so cores pull cleanly out of their open cutaway shell into unobstructed view.

## CLI & Local Validation Workflow

Run OpenCutaway from any terminal with zero API key setup for public repos, docs, and human proteins directly via GitHub:

```bash
# Generate a receipt-pinned CutawayScene JSON from a live repository (keyless, 0 credits)
npx --yes github:PeiSaiYong/opencutaway https://github.com/firecrawl/firecrawl --json

# Compile any human protein live from UniProtKB/Swiss-Prot (0 credits, 0 API keys)
npx --yes github:PeiSaiYong/opencutaway protein:EGFR --json

# Inspect one of the bundled verified presets
npx --yes github:PeiSaiYong/opencutaway --preset nvda --json
npx --yes github:PeiSaiYong/opencutaway --preset tp53 --json

# Launch the interactive Three.js 3D CAD Studio locally
([ -d /tmp/opencutaway/.git ] || git clone --depth 1 https://github.com/PeiSaiYong/opencutaway.git /tmp/opencutaway) && npm --prefix /tmp/opencutaway start
```

Always validate any custom scene JSON against `src/schema.mjs` before publishing or sharing with your team.
