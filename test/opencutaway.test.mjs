import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "../public/vendor/three-0.187.0.min.js";
import {
  buildSolidGeometry,
  computeExplodePlan,
  cutInTwo,
  measureActiveOverlaps,
} from "../public/explode-solver.mjs";

import {
  EVIDENCE_TIERS,
  SCENE_MODES,
  SOLID_KINDS,
  SOLID_ROLES,
  validateCutawayScene,
} from "../src/schema.mjs";
import {
  compileFiscalSegmentsScene,
  compileProteinScene,
  compileRepoOrUrlScene,
  detectTargetMode,
  fetchUniProtMarkdown,
  formatCurrency,
  isGithubOwnerRepoSlug,
  isSafePublicHttpsUrl,
  scrapeUrlWithFirecrawl,
} from "../src/grounding.mjs";
import { PRESET_CATALOG, createWorkerHandler, resolvePresetAlias } from "../src/worker.mjs";
import { startLocalServer } from "../src/server.mjs";

const execFileAsync = promisify(execFile);
const CLI_PATH = path.resolve(fileURLToPath(new URL("../bin/opencutaway.mjs", import.meta.url)));

function makeValidScene() {
  return {
    schemaVersion: "1.0",
    id: "sample-cutaway",
    mode: "repo",
    title: "Sample Cutaway Scene",
    subtitle: "Grounded architectural cutaway for unit test validation.",
    target: "https://github.com/example/sample",
    verificationBadge: "Keyless /v2/scrape - Verified",
    creditCost: 0,
    explodeAxis: [0, 1, 0],
    cutawayPlane: { normal: [0, 0, -1], constant: 0.15 },
    camera: { distance: 13.5, azimuthDeg: 38, elevationDeg: 26 },
    groups: [
      { id: "grp-outer", label: "Outer Layer", explodeOffset: [0, 1.4, 0], order: 1 },
      { id: "grp-base", label: "Base Layer", explodeOffset: [0, -1.4, 0], order: 2 },
    ],
    solids: [
      {
        id: "solid-shell",
        groupId: "grp-outer",
        kind: "box",
        label: "API Gateway Shell",
        role: "shell",
        evidenceTier: "verified",
        position: [0, 1, 0],
        size: [4.5, 1.4, 3.6],
        color: "#10b981",
        opacity: 0.32,
        clippable: true,
        receiptId: "rcpt-shell",
      },
      {
        id: "solid-core",
        groupId: "grp-outer",
        kind: "cyl",
        label: "Scrape Worker Core",
        role: "core",
        evidenceTier: "experimental",
        position: [0, 1, 0],
        size: [0.8, 0.9, 0.8],
        rotationDeg: [0, 15, 0],
        localExplodeOffset: [1.2, 0.2, 0.4],
        color: "#f97316",
        opacity: 0.95,
        clippable: false,
        receiptId: "rcpt-core",
      },
      {
        id: "solid-ring",
        groupId: "grp-base",
        kind: "ring",
        label: "Telemetry Ring",
        role: "connector",
        evidenceTier: "unverified",
        position: [0, -1.2, 0],
        size: [2.4, 0.2, 2.4],
        color: "#f59e0b",
        opacity: 0.85,
        clippable: false,
        receiptId: "rcpt-ring",
      },
    ],
    receipts: {
      "rcpt-shell": {
        id: "rcpt-shell",
        title: "API Gateway",
        badge: "Live Firecrawl /v2/scrape",
        evidenceTier: "verified",
        sourceTool: "firecrawl:/v2/scrape",
        sourceUrl: "https://github.com/example/sample#api",
        sourcePath: "README.md > API Gateway",
        verbatimQuote: "Handles incoming requests and dispatches scrape jobs.",
        metrics: [{ label: "Endpoints", value: "2" }],
        observedAt: "2026-12-14T18:31:18Z",
      },
      "rcpt-core": {
        id: "rcpt-core",
        title: "Scrape Worker",
        badge: "Live Firecrawl /v2/scrape",
        evidenceTier: "experimental",
        sourceTool: "firecrawl:/v2/scrape",
        sourceUrl: "https://github.com/example/sample#worker",
        sourcePath: "README.md > Worker",
        verbatimQuote: "Executes headless extraction pipelines in sandboxed processes.",
        metrics: [],
        observedAt: "2026-12-14T18:31:18+08:00",
      },
      "rcpt-ring": {
        id: "rcpt-ring",
        title: "Telemetry Ring",
        badge: "No evidence tag",
        evidenceTier: "unverified",
        sourceTool: "firecrawl:/v2/scrape",
        sourceUrl: "https://github.com/example/sample#telemetry",
        sourcePath: "README.md > Telemetry",
        verbatimQuote: "Optional note without experimental tag.",
        metrics: [{ label: "Status", value: "Untagged" }],
        observedAt: "2026-12-14T18:31:18.445Z",
      },
    },
  };
}

test("schema exports required enum arrays and validates a compliant CutawayScene", () => {
  assert.deepEqual([...SOLID_KINDS], ["box", "cyl", "ball", "ring", "tube"]);
  assert.deepEqual([...SOLID_ROLES], ["shell", "core", "layer", "connector"]);
  assert.deepEqual([...EVIDENCE_TIERS], ["verified", "experimental", "unverified"]);
  assert.deepEqual([...SCENE_MODES], ["repo", "url", "ticker", "protein"]);

  const res = validateCutawayScene(makeValidScene());
  assert.equal(res.ok, true);
  assert.deepEqual(res.scene.solids[0].rotationDeg, [0, 0, 0]);
  assert.deepEqual(res.scene.solids[0].localExplodeOffset, [0, 0, 0]);
  assert.deepEqual(JSON.parse(JSON.stringify(res.scene)), res.scene);
});

test("validateCutawayScene rejects uncited solids, tier mismatches, invalid observedAt, forbidden prototype keys, and bad bounds", () => {
  const uncited = makeValidScene();
  uncited.solids[0].receiptId = "rcpt-missing";
  const rUncited = validateCutawayScene(uncited);
  assert.equal(rUncited.ok, false);
  assert.ok(rUncited.errors.some((e) => e.includes("receiptId")));

  const tierMismatch = makeValidScene();
  tierMismatch.solids[2].evidenceTier = "verified";
  const rTier = validateCutawayScene(tierMismatch);
  assert.equal(rTier.ok, false);
  assert.ok(rTier.errors.some((e) => e.includes("evidenceTier")));

  for (const badTs of ["unknown", "2026-12-14", "2026-12-14T18:31:18", "2026-02-30T00:00:00Z"]) {
    const badObs = makeValidScene();
    badObs.receipts["rcpt-shell"].observedAt = badTs;
    const rObs = validateCutawayScene(badObs);
    assert.equal(rObs.ok, false, `Expected rejected observedAt: ${badTs}`);
    assert.ok(rObs.errors.some((e) => e.includes("observedAt")));
  }

  // Check #2 item 21: reject __proto__, constructor, prototype in receipts, groups, and solids
  for (const badKey of ["__proto__", "constructor", "prototype"]) {
    const rawJson = JSON.stringify(makeValidScene()).replaceAll("rcpt-shell", badKey);
    const parsed = JSON.parse(rawJson);
    const rProto = validateCutawayScene(parsed);
    assert.equal(rProto.ok, false, `Expected forbidden receipt key rejected: ${badKey}`);
    assert.ok(rProto.errors.some((e) => e.includes("forbidden") || e.includes("safe key")));

    const badGroup = makeValidScene();
    badGroup.groups[0].id = badKey;
    badGroup.solids[0].groupId = badKey;
    assert.equal(validateCutawayScene(badGroup).ok, false, `Expected forbidden group.id rejected: ${badKey}`);

    const badSolid = makeValidScene();
    badSolid.solids[0].id = badKey;
    assert.equal(validateCutawayScene(badSolid).ok, false, `Expected forbidden solid.id rejected: ${badKey}`);
  }

  const badUrl = makeValidScene();
  badUrl.receipts["rcpt-shell"].sourceUrl = "http://github.com/example/sample";
  assert.equal(validateCutawayScene(badUrl).ok, false);

  const nanPos = makeValidScene();
  nanPos.solids[0].position = [Number.NaN, 0, 0];
  assert.equal(validateCutawayScene(nanPos).ok, false);

  const outOfBounds = makeValidScene();
  outOfBounds.solids[0].position = [30, 0, 0];
  outOfBounds.solids[0].size = [0.01, 25, 1];
  outOfBounds.solids[0].opacity = 0.05;
  outOfBounds.solids[0].color = "#fff";
  const rBounds = validateCutawayScene(outOfBounds);
  assert.equal(rBounds.ok, false);
  assert.ok(rBounds.errors.some((e) => e.includes("position")));
  assert.ok(rBounds.errors.some((e) => e.includes("size")));
  assert.ok(rBounds.errors.some((e) => e.includes("opacity")));
  assert.ok(rBounds.errors.some((e) => e.includes("color")));
});

test("detectTargetMode & isGithubOwnerRepoSlug separate GitHub slugs from dotted domain paths", () => {
  // Check #2 item 10: dotted hostnames like docs.example.org/guide are URLs, NOT GitHub owner/repo
  assert.equal(isGithubOwnerRepoSlug("firecrawl/firecrawl"), true);
  assert.equal(isGithubOwnerRepoSlug("preactjs/preact"), true);
  assert.equal(isGithubOwnerRepoSlug("docs.example.org/guide"), false);
  assert.equal(detectTargetMode("docs.example.org/guide"), "url");
  assert.equal(detectTargetMode("https://github.com/firecrawl/firecrawl"), "repo");
  assert.equal(detectTargetMode("firecrawl/firecrawl"), "repo");
  assert.equal(detectTargetMode("https://docs.firecrawl.dev/features/scrape"), "url");
  assert.equal(detectTargetMode("http://127.0.0.1/internal"), "url");
  assert.equal(detectTargetMode("localhost"), "url");
  assert.equal(detectTargetMode("metadata"), "url");

  assert.equal(detectTargetMode("ticker:NVDA"), "ticker");
  assert.equal(detectTargetMode("NVDA"), "ticker");
  assert.equal(detectTargetMode("BRK.B"), "ticker");
  assert.equal(detectTargetMode("NASDAQ:MSFT"), "ticker");
  assert.equal(detectTargetMode("GAPDH"), "ticker");
  assert.equal(detectTargetMode("gapdh"), "ticker");

  assert.equal(detectTargetMode("protein:TP53"), "protein");
  assert.equal(detectTargetMode("TP53"), "protein");
  assert.equal(detectTargetMode("tp53"), "protein");
  assert.equal(detectTargetMode("P04637"), "protein");
  assert.equal(detectTargetMode("P04406"), "protein");
  assert.equal(detectTargetMode("P53_HUMAN"), "protein");
  assert.equal(detectTargetMode("BRCA1"), "protein");
});

test("isSafePublicHttpsUrl blocks SSRF vectors and permits only public https:// hostnames", () => {
  const blocked = [
    "http://127.0.0.1",
    "https://127.0.0.1",
    "https://169.254.169.254/latest/meta-data",
    "https://localhost",
    "https://localhost./api",
    "https://printer.local/",
    "https://metadata.google.internal/computeMetadata/v1",
    "https://10.0.0.5/",
    "https://172.16.0.1/",
    "https://192.168.1.1/",
    "https://0.0.0.0/",
    "https://[::1]/",
    "https://user:pass@github.com/firecrawl/firecrawl",
    "http://github.com/firecrawl/firecrawl",
    "file:///etc/passwd",
    "https://example.com:8443/internal",
  ];
  for (const url of blocked) {
    assert.equal(isSafePublicHttpsUrl(url), false, `Expected blocked URL: ${url}`);
  }
  assert.equal(isSafePublicHttpsUrl("https://docs.example.org/guide"), true);
});

test("scrapeUrlWithFirecrawl handles keyless, Bearer key, SSRF blocking, and metadata.statusCode >= 400", async () => {
  const calls = [];
  let responseMeta = { sourceURL: "https://docs.example.com/guide", creditsUsed: 3, statusCode: 200 };
  const mockFetch = async (endpoint, init) => {
    calls.push({ endpoint, init });
    return new Response(
      JSON.stringify({
        success: true,
        data: {
          markdown: "# Demo\n\n## Edge\nHandles API traffic.\n",
          metadata: responseMeta,
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  const keyless = await scrapeUrlWithFirecrawl("https://docs.example.com/guide", { fetchImpl: mockFetch });
  assert.equal(calls[0].init.headers.Authorization, undefined);
  assert.equal(keyless.keyless, true);
  assert.equal(keyless.creditCost, 0);

  const keyed = await scrapeUrlWithFirecrawl("https://docs.example.com/guide", {
    apiKey: "fc-test-key",
    fetchImpl: mockFetch,
  });
  assert.equal(calls[1].init.headers.Authorization, "Bearer fc-test-key");
  assert.equal(keyed.keyless, false);
  assert.equal(keyed.creditCost, 3);

  // Check #2 item 13: HTTP 200 Firecrawl envelope with upstream metadata.statusCode >= 400 -> 422
  responseMeta = { sourceURL: "https://docs.example.com/missing", statusCode: 404 };
  await assert.rejects(
    () => scrapeUrlWithFirecrawl("https://docs.example.com/missing", { fetchImpl: mockFetch }),
    (err) => err.status === 422 && /HTTP 404/.test(err.message),
  );
});

test("compileRepoOrUrlScene enforces verbatim short lines, reference-image rejection, same-origin permalinks, real headings, and repo credit defaults", () => {
  // Check #2 item 15: reference-style image-only markdown rejected with 422
  assert.throws(
    () =>
      compileRepoOrUrlScene({
        url: "https://docs.example.org/gallery",
        markdown: [
          "[![Logo][logo-img]][home]",
          "![Banner][banner-img]",
          "",
          "[logo-img]: https://docs.example.org/logo.png",
          "[banner-img]: https://docs.example.org/banner.png",
          "[home]: https://docs.example.org",
        ].join("\n"),
      }),
    (err) => err.status === 422,
  );

  // Check #2 items 14, 16, 17:
  // - short line "not" preserved verbatim
  // - H2-only document emits ONLY real H2 layers (NO invented "Primary Runtime Core" / fake H3)
  // - cross-origin Permalink ignored in favor of baseUrl
  const h2OnlyMd = [
    "## Access Policy",
    "[Permalink: Evil](https://evil.example.net/phish)",
    "Access is",
    "not",
    "available outside the US.",
    "",
    "## Runtime_Config",
    "[Permalink: Config](https://docs.example.org/policy#config)",
    "Configure **APP_MODE** and `my_tool` with _strict_ validation.",
  ].join("\n");

  const h2Scene = compileRepoOrUrlScene({
    url: "https://docs.example.org/policy",
    markdown: h2OnlyMd,
    observedAt: "2026-12-14T18:31:18Z",
  });
  assert.equal(validateCutawayScene(h2Scene).ok, true);
  assert.equal(h2Scene.solids.length, 2, "Must emit only the 2 real H2 sections without fabricating H3 cores");
  assert.ok(!h2Scene.solids.some((s) => s.role === "core" || /Primary Runtime Core/i.test(s.label)));
  assert.ok(
    Object.values(h2Scene.receipts).every((r) => !r.metrics.some((m) => m.label === "Section Depth" && m.value === "H3")),
  );

  const policyReceipt = Object.values(h2Scene.receipts).find((r) => r.title === "Access Policy");
  assert.ok(policyReceipt.verbatimQuote.includes("Access is not available outside the US."));
  assert.equal(policyReceipt.sourceUrl, "https://docs.example.org/policy", "Cross-origin permalink must be rejected");

  const configReceipt = Object.values(h2Scene.receipts).find((r) => r.title === "Runtime_Config");
  assert.equal(configReceipt.sourceUrl, "https://docs.example.org/policy#config", "Same-origin permalink accepted");
  assert.ok(configReceipt.verbatimQuote.includes("APP_MODE") && configReceipt.verbatimQuote.includes("my_tool"));

  // Check #2 item 8: repoMeta without explicit creditCost defaults to 5 (Alexandria GitHub Repo cost)
  const repoScene = compileRepoOrUrlScene({
    url: "https://github.com/firecrawl/firecrawl",
    markdown: "## Cloud\nRuns hosted scrape.\n### Scrape\nExtracts markdown.\n## Local\nRuns locally.\n",
    repoMeta: { full_name: "firecrawl/firecrawl", stars: 220338, language: "TypeScript" },
    observedAt: "2026-12-14T18:31:18Z",
  });
  assert.equal(repoScene.creditCost, 5);
});

test("compileFiscalSegmentsScene covers all 8 financial integrity invariants (Check #2 items 1-8)", () => {
  // 1) NVIDIA rollup fixture: top-level annual uses &type=10-K, rollup children use general SEC EDGAR URL, default creditCost=60, zero protrusion
  const nvdaScene = compileFiscalSegmentsScene({
    ticker: "NVDA",
    profile: {
      companyKey: "NASDAQ_NVDA",
      displayNameEnglish: "NVIDIA Corporation",
      cik: "1045810",
      marketCapUsd: 3060720000000,
      primaryListing: { ticker: "NVDA" },
    },
    segmentsPayload: {
      reportingCurrency: "USD",
      metrics: [
        { metricId: "3_KPIS_22395", metricName: "Hyperscale Revenue", metricType: "Segment", isCurrency: true },
        { metricId: "3_KPIS_41276", metricName: "AI Clouds Revenue", metricType: "Segment", isCurrency: true },
        { metricId: "3_KPIS_47370", metricName: "Data Center Revenue", metricType: "Segment", isCurrency: true },
        { metricId: "3_KPIS_24630", metricName: "Gaming Revenue", metricType: "Segment", isCurrency: true },
      ],
      segmentGroups: [
        {
          title: "Revenue",
          metrics: [
            { metricId: "3_KPIS_22395", metricName: "Hyperscale Revenue", isRollup: false, rollupMetrics: [] },
            { metricId: "3_KPIS_41276", metricName: "AI Clouds Revenue", isRollup: false, rollupMetrics: [] },
            {
              metricId: "3_KPIS_47370",
              metricName: "Data Center Revenue",
              isRollup: true,
              rollupMetrics: [
                { metricId: "3_KPIS_22395", metricLabel: "Hyperscale Revenue", isRollup: false },
                { metricId: "3_KPIS_41276", metricLabel: "AI Clouds Revenue", isRollup: false },
              ],
            },
            { metricId: "3_KPIS_24630", metricName: "Gaming Revenue", isRollup: false, rollupMetrics: [] },
          ],
        },
      ],
      data: [
        {
          periodId: "3_Annual_2026-01-25",
          periodType: "Annual",
          reportDate: "2026-01-25",
          fiscalYear: 2026,
          metricsValues: {
            "3_KPIS_22395": 123781000000,
            "3_KPIS_41276": 69956000000,
            "3_KPIS_47370": 193737000000,
            "3_KPIS_24630": 16042000000,
          },
        },
      ],
    },
    observedAt: "2026-12-14T18:31:18Z",
  });
  assert.equal(validateCutawayScene(nvdaScene).ok, true);
  assert.equal(nvdaScene.creditCost, 60);

  const dcShell = nvdaScene.solids.find((s) => s.role === "shell");
  const dcCores = nvdaScene.solids.filter((s) => s.role === "core");
  assert.equal(
    nvdaScene.receipts[dcShell.receiptId].sourceUrl,
    "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0001045810&type=10-K",
  );
  for (const core of dcCores) {
    assert.equal(
      nvdaScene.receipts[core.receiptId].sourceUrl,
      "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0001045810",
      "Check #2 item 7: rollup child breakdowns must use general SEC EDGAR company URL without &type=10-K",
    );
    const [w, h, d] = dcShell.size;
    assert.ok(Math.abs(core.position[0]) + core.size[0] <= w / 2 - 0.18 + 1e-9);
    assert.ok(core.size[0] <= d / 2 - 0.18 + 1e-9);
    assert.ok(core.size[1] <= h - 0.2 + 1e-9);
  }

  // 2) Check #2 item 1: missing/zero rollup parent keeps populated children as independent top-level segments
  const orphanChildrenScene = compileFiscalSegmentsScene({
    ticker: "ORPH",
    profile: { companyKey: "NASDAQ_ORPH", displayNameEnglish: "Orphan Parent Corp" },
    segmentsPayload: {
      segmentGroups: [
        {
          title: "Revenue",
          metrics: [
            {
              metricId: "P_ROLLUP",
              metricName: "Cloud Rollup Revenue",
              isRollup: true,
              rollupMetrics: [
                { metricId: "C1", metricLabel: "IaaS Revenue", isRollup: false },
                { metricId: "C2", metricLabel: "SaaS Revenue", isRollup: false },
              ],
            },
            { metricId: "C1", metricName: "IaaS Revenue", isRollup: false, rollupMetrics: [] },
            { metricId: "C2", metricName: "SaaS Revenue", isRollup: false, rollupMetrics: [] },
          ],
        },
      ],
      data: [
        {
          periodId: "FY2026",
          periodType: "Annual",
          reportDate: "2026-01-31",
          fiscalYear: 2026,
          metricsValues: { P_ROLLUP: 0, C1: 600_000_000, C2: 400_000_000 },
        },
      ],
    },
    observedAt: "2026-12-14T18:31:18Z",
  });
  assert.equal(orphanChildrenScene.solids.length, 2, "Populated children of zero/missing rollup parent must remain top-level");
  assert.ok(orphanChildrenScene.subtitle.includes("$1.00B"));

  // 3) Check #2 item 2: missing segmentGroups fallback preserves isRollup and rollupMetrics (zero double-counting)
  const noGroupScene = compileFiscalSegmentsScene({
    ticker: "NOGP",
    profile: { companyKey: "NASDAQ_NOGP", displayNameEnglish: "No Group Corp" },
    segmentsPayload: {
      metrics: [
        {
          metricId: "R_TOTAL",
          metricName: "Core Platform Revenue",
          metricType: "Segment",
          isCurrency: true,
          isRollup: true,
          rollupMetrics: [{ metricId: "R_SUB1", metricLabel: "API Revenue" }],
        },
        { metricId: "R_SUB1", metricName: "API Revenue", metricType: "Segment", isCurrency: true, isRollup: false },
        { metricId: "R_OTHER", metricName: "Services Revenue", metricType: "Segment", isCurrency: true, isRollup: false },
      ],
      data: [
        {
          periodId: "FY2026",
          periodType: "Annual",
          reportDate: "2026-01-31",
          fiscalYear: 2026,
          metricsValues: { R_TOTAL: 800_000_000, R_SUB1: 800_000_000, R_OTHER: 200_000_000 },
        },
      ],
    },
    observedAt: "2026-12-14T18:31:18Z",
  });
  assert.ok(noGroupScene.subtitle.includes("$1.00B"), "Fallback without segmentGroups must not double-count rollups");

  // 4) Check #2 items 3, 4, 5: prefer "Revenue by Geography" over "Operating Income", ignore inline metricFormat="Count", format EUR without "$"
  assert.equal(formatCurrency(689_250_000, "EUR"), "EUR 689.25M");
  const eurGeoScene = compileFiscalSegmentsScene({
    ticker: "ASML",
    profile: { companyKey: "NASDAQ_ASML", displayNameEnglish: "ASML Holding N.V.", reportingCurrency: "EUR" },
    segmentsPayload: {
      currency: "EUR",
      segmentGroups: [
        {
          title: "Operating Income",
          metrics: [{ metricId: "OP1", metricName: "Operating Income", isRollup: false }],
        },
        {
          title: "Revenue by Geography",
          metrics: [
            { metricId: "G_EU", metricName: "Europe Revenue", isRollup: false },
            { metricId: "G_US", metricName: "United States Revenue", isRollup: false },
            { metricId: "G_UNITS", metricName: "Systems Shipped", metricFormat: "Count", isRollup: false },
          ],
        },
      ],
      data: [
        {
          periodId: "Annual_2025",
          periodType: "Annual",
          reportDate: "2025-12-31",
          fiscalYear: 2025,
          metricsValues: { OP1: 9_000_000_000, G_EU: 689_250_000, G_US: 310_750_000, G_UNITS: 450 },
        },
      ],
    },
    observedAt: "2026-12-14T18:31:18Z",
  });
  assert.equal(eurGeoScene.solids.length, 2, "Must select Revenue by Geography and exclude inline Count metric");
  assert.ok(eurGeoScene.subtitle.includes("EUR 1.00B") && !eurGeoScene.subtitle.includes("$"));
  assert.ok(eurGeoScene.solids[0].label.includes("EUR 689.25M"));
  assert.ok(Object.values(eurGeoScene.receipts)[0].verbatimQuote.includes("currency=EUR"));

  // 5) Check #2 item 6: quarterly-only labels "Q1 FY2027" (not "Audited FY2027") and compares Q1 FY2027 vs Q1 FY2026 (+100.0%), NOT Q4 FY2026 (+33.3%)
  const quarterlyScene = compileFiscalSegmentsScene({
    ticker: "QCORP",
    profile: { companyKey: "NASDAQ_QCORP", displayNameEnglish: "Quarter Corp", cik: "99999" },
    segmentsPayload: {
      segmentGroups: [{ title: "Revenue", metrics: [{ metricId: "Q_REV", metricName: "Cloud Revenue", isRollup: false }] }],
      data: [
        { periodId: "Q1_FY2027", periodType: "Quarterly", reportDate: "2026-04-26", fiscalYear: 2027, fiscalQuarter: 1, metricsValues: { Q_REV: 100_000_000 } },
        { periodId: "Q4_FY2026", periodType: "Quarterly", reportDate: "2026-01-25", fiscalYear: 2026, fiscalQuarter: 4, metricsValues: { Q_REV: 75_000_000 } },
        { periodId: "Q1_FY2026", periodType: "Quarterly", reportDate: "2025-04-27", fiscalYear: 2026, fiscalQuarter: 1, metricsValues: { Q_REV: 50_000_000 } },
      ],
    },
    observedAt: "2026-12-14T18:31:18Z",
  });
  assert.ok(quarterlyScene.title.includes("Q1 FY2027"));
  assert.ok(!/Audited/i.test(quarterlyScene.subtitle), "Quarterly period must not be labeled Audited");
  assert.ok(!/Audited/i.test(quarterlyScene.verificationBadge));
  const qReceipt = Object.values(quarterlyScene.receipts)[0];
  assert.equal(qReceipt.metrics.find((m) => m.label === "YoY Growth")?.value, "+100.0%");
  assert.equal(qReceipt.sourceUrl, "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0000099999");
});

test("compileProteinScene derives dynamic organelle labels, rejects missing/function-only entries, and labels non-isoform untagged notes", () => {
  // Check #2 item 19: missing entry / sentinel-only / function-only -> 422
  assert.throws(
    () => compileProteinScene({ protein: "NOPE", uniprotMarkdown: "No UniProtKB/Swiss-Prot entry matches NOPE." }),
    (err) => err.status === 422,
  );
  assert.throws(
    () =>
      compileProteinScene({
        protein: "FUNCONLY",
        uniprotMarkdown: [
          "# FUNCONLY (Q88888, FUNC_HUMAN), Homo sapiens",
          "Function-only record.",
          "Subcellular location",
          "- No statement in this entry.",
          "Function",
          "- Catalyzes transcription in vitro. Experimental [pmid:12345]",
        ].join("\n"),
      }),
    (err) => err.status === 422,
  );

  // Check #2 items 18 & 19: dynamic labels (Nucleolus, Mitochondrion) + non-isoform untagged notes label
  const dynamicMd = [
    "# DYN1 (Q77777, DYN1_HUMAN), Homo sapiens",
    "Dynamic test protein.",
    "",
    "Subcellular location",
    "- Cytoplasm. Experimental [pmid:10000001]",
    "- Nucleolus. Experimental [pmid:10000002]",
    "- Mitochondrion. Experimental [pmid:10000003]",
    "- Note: Transient stress localization reported in vitro. No evidence tag",
    "",
    "Source: https://www.uniprot.org/uniprotkb/Q77777/entry. Protein data from UniProtKB/Swiss-Prot release 2026_04.",
  ].join("\n");

  const dynScene = compileProteinScene({
    protein: "DYN1",
    uniprotMarkdown: dynamicMd,
    observedAt: "2026-12-14T18:31:18Z",
  });
  assert.equal(validateCutawayScene(dynScene).ok, true);
  assert.equal(dynScene.solids.find((s) => s.id === "core-pml-body")?.label, "Nucleolus");
  assert.equal(dynScene.solids.find((s) => s.id === "core-mitochondrion")?.label, "Mitochondrion");
  assert.equal(dynScene.solids.find((s) => s.id === "shell-cytoplasm")?.label, "Cytoplasm Shell");
  const untaggedSolid = dynScene.solids.find((s) => s.evidenceTier === "unverified");
  assert.equal(untaggedSolid?.label, "Untagged Subcellular Notes (No Evidence Tag)");
});

test("createWorkerHandler enforces 0 preset credits, 503 on missing preset asset, UTF-8 413 limit, dotted URL routing, and upstream 404 -> 422", async () => {
  // Check #2 item 8: bundled presets report creditCost: 0
  for (const preset of PRESET_CATALOG) {
    assert.equal(preset.creditCost, 0);
  }

  let fetchCalls = 0;
  let lastScrapedUrl = "";
  const mockFetch = async (_endpoint, init) => {
    fetchCalls += 1;
    const reqBody = JSON.parse(init.body);
    lastScrapedUrl = reqBody.url;
    return new Response(
      JSON.stringify({
        success: true,
        data: {
          markdown: "## Architecture\nRuns cleanly at the edge.\n## Storage\nPersists snapshots.\n",
          metadata: { sourceURL: reqBody.url, statusCode: 200, creditsUsed: 1 },
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  // Check #2 item 9: missing preset asset returns 503 and NEVER falls through to live scrape
  const missingAssetHandler = createWorkerHandler({
    fetchImpl: mockFetch,
    loadPreset: async () => null,
  });
  const missingPresetRes = await missingAssetHandler(
    new Request("https://opencutaway.test/api/cutaway", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "https://github.com/firecrawl/firecrawl" }),
    }),
  );
  assert.equal(missingPresetRes.status, 503);
  assert.equal(fetchCalls, 0, "Missing preset asset must never trigger paid/live scrape fallback");

  const handler = createWorkerHandler({
    fetchImpl: mockFetch,
    loadPreset: async (id) => ({ ...makeValidScene(), id }),
  });

  // Check #2 item 11: multibyte UTF-8 body exceeding 8,192 bytes returns 413
  const multibyteBody = JSON.stringify({ target: "界".repeat(3000) }); // 9,014 UTF-8 bytes
  assert.ok(Buffer.byteLength(multibyteBody, "utf8") > 8192);
  const tooLargeRes = await handler(
    new Request("https://opencutaway.test/api/cutaway", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: multibyteBody,
    }),
  );
  assert.equal(tooLargeRes.status, 413);
  assert.equal(fetchCalls, 0);

  // Check #2 item 10: docs.example.org/guide routes to https://docs.example.org/guide (NOT github.com)
  const dottedRes = await handler(
    new Request("https://opencutaway.test/api/cutaway", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "docs.example.org/guide" }),
    }),
  );
  assert.equal(dottedRes.status, 200);
  assert.equal(lastScrapedUrl, "https://docs.example.org/guide");
  assert.equal(resolvePresetAlias("nvda"), "nvda");
});

test("startLocalServer serves API/static routes and returns clean HTTP 413 without socket reset on oversized body", async () => {
  const srv = await startLocalServer(0, "127.0.0.1");
  try {
    const health = await fetch(`${srv.url}/api/health`);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);

    // Check #2 item 12: >64 KB POST returns clean HTTP 413 JSON response (zero UND_ERR_SOCKET reset)
    const bigPayload = JSON.stringify({ target: "x".repeat(75_000) });
    const bigRes = await fetch(`${srv.url}/api/cutaway`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: bigPayload,
    });
    assert.equal(bigRes.status, 413);
    const bigBody = await bigRes.json();
    assert.ok(bigBody.error.includes("maximum allowed size"));

    const traversal = await fetch(`${srv.url}/%2e%2e/package.json`);
    assert.ok(traversal.status === 403 || traversal.status === 404);
  } finally {
    await srv.close();
  }
});

test("CLI bin/opencutaway.mjs reports accurate tier breakdown on tp53 preset and enforces flags/limits", async () => {
  // Check #2 item 20: accurate verified/experimental/unverified receipt breakdown on tp53 preset
  const tp53Run = await execFileAsync(process.execPath, [CLI_PATH, "--preset", "tp53"]);
  assert.ok(
    tp53Run.stdout.includes("8 receipts (0 verified, 7 experimental, 1 unverified)"),
    `Expected accurate tier breakdown, got:\n${tp53Run.stdout}`,
  );

  await assert.rejects(
    () => execFileAsync(process.execPath, [CLI_PATH, "--unknown-flag"]),
    (err) => err.code === 2 && String(err.stdout).includes("Unknown flag"),
  );

  await assert.rejects(
    () => execFileAsync(process.execPath, [CLI_PATH, "http://127.0.0.1", "--json"]),
    (err) => err.code === 2 && String(err.stdout).includes("Blocked unsafe"),
  );

  await assert.rejects(
    () => execFileAsync(process.execPath, [CLI_PATH, `https://example.com/${"a".repeat(300)}`, "--json"]),
    (err) => err.code === 2 && String(err.stdout).includes("maximum allowed length"),
  );
});

const REPO_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

test("V2 grounding fixes intro-less H2->H3 provenance, fenced-code & GFM divider hygiene, and non-README GitHub sourcePath", () => {
  const readmeMd = fs.readFileSync(path.join(REPO_ROOT, "README.md"), "utf8");
  const scene = compileRepoOrUrlScene({
    url: "https://github.com/PeiSaiYong/opencutaway",
    markdown: readmeMd,
    observedAt: "2026-12-15T00:00:00Z",
  });
  assert.equal(validateCutawayScene(scene).ok, true);

  const receipts = Object.values(scene.receipts);
  const portableCli = receipts.find((r) => r.title.startsWith("Portable CLI Install"));
  assert.ok(portableCli, "Expected Portable CLI Install receipt from README.md");
  assert.ok(
    portableCli.sourcePath.includes("Install as an Agent Skill > Portable CLI Install"),
    `Expected parent heading preserved, got: ${portableCli.sourcePath}`,
  );
  assert.ok(
    !portableCli.sourcePath.includes("Three Verified Showcase Modes"),
    `Stale unrelated H2 parent leaked into sourcePath: ${portableCli.sourcePath}`,
  );

  for (const r of receipts) {
    assert.ok(
      !/\|\s*:?-+:?\s*\|/.test(r.verbatimQuote),
      `GFM table divider leaked into verbatimQuote for "${r.title}": ${r.verbatimQuote}`,
    );
    const refMetric = (r.metrics || []).find((m) => m.label === "Referenced");
    if (refMetric) {
      assert.ok(
        !/\b(?:bash|npx skills|npm start)\b/i.test(refMetric.value),
        `Fenced code block leaked into Referenced metric for "${r.title}": ${refMetric.value}`,
      );
    }
  }

  // Non-README GitHub blob URL must cite the real filename (SECURITY.md), never README.md
  const secScene = compileRepoOrUrlScene({
    url: "https://github.com/example/repo/blob/main/SECURITY.md",
    markdown: "## Disclosure Policy\nReport security bugs privately via GitHub Security Advisories.\n\n## Scope\nCovers production Workers and CLI packages.\n",
    observedAt: "2026-12-15T00:00:00Z",
  });
  assert.equal(validateCutawayScene(secScene).ok, true);
  for (const r of Object.values(secScene.receipts)) {
    assert.ok(
      r.sourcePath.includes("SECURITY.md"),
      `Expected SECURITY.md in sourcePath, got: ${r.sourcePath}`,
    );
    assert.ok(!r.sourcePath.includes("README.md"), `Fabricated README.md path on non-README URL: ${r.sourcePath}`);
  }
});

test("V2 worker supports live UniProt protein routing, segmentsPayload Fiscal compile, keyless-first fallback, X-Frame-Options, and IP rate limit", async () => {
  const uniprotEntry = {
    entryType: "UniProtKB reviewed (Swiss-Prot)",
    primaryAccession: "P38398",
    uniProtkbId: "BRCA1_HUMAN",
    genes: [{ geneName: { value: "BRCA1" } }],
    organism: { scientificName: "Homo sapiens", taxonId: 9606 },
    proteinDescription: {
      recommendedName: { fullName: { value: "Breast cancer type 1 susceptibility protein" } },
    },
    entryAudit: { lastAnnotationUpdateDate: "2026-11-01" },
    comments: [
      {
        commentType: "SUBCELLULAR LOCATION",
        subcellularLocations: [
          {
            location: {
              value: "Nucleus",
              evidences: [{ evidenceCode: "ECO:0000269", source: "PubMed", id: "1000001" }],
            },
          },
          {
            location: {
              value: "Cytoplasm",
              evidences: [{ evidenceCode: "ECO:0000269", source: "PubMed", id: "1000002" }],
            },
          },
        ],
        note: {
          texts: [{ value: "Localizes to nuclear foci during DNA damage response", evidences: [] }],
        },
      },
    ],
    uniProtKBCrossReferences: [],
  };

  let firecrawlCalls = 0;
  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith("https://rest.uniprot.org/")) {
      if (u.includes("A0A2R8Y644")) {
        return new Response(
          JSON.stringify({
            ...uniprotEntry,
            entryType: "UniProtKB unreviewed (TrEMBL)",
            primaryAccession: "A0A2R8Y644",
          }),
          { status: 200, headers: { "Content-Type": "application/json", "X-UniProt-Release": "2026_04" } },
        );
      }
      if (u.includes("INS1")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                ...uniprotEntry,
                primaryAccession: "P01325",
                uniProtkbId: "INS1_MOUSE",
                organism: { scientificName: "Mus musculus", taxonId: 10090 },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json", "X-UniProt-Release": "2026_04" } },
        );
      }
      const payload = u.includes("/search?") ? { results: [uniprotEntry] } : uniprotEntry;
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json", "X-UniProt-Release": "2026_04" },
      });
    }
    if (u.startsWith("https://api.github.com/repos/")) {
      return new Response(
        JSON.stringify({
          full_name: "octocat/Hello-World",
          description: "Test repo",
          stargazers_count: 100,
          forks_count: 10,
          language: "JavaScript",
          license: { spdx_id: "MIT" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (u.includes("api.firecrawl.dev/v2/scrape")) {
      firecrawlCalls += 1;
      const auth = init?.headers?.Authorization || "";
      const body = JSON.parse(init.body || "{}");
      if (body.url === "https://docs.example.org/fallback" && !auth) {
        return new Response(JSON.stringify({ success: false, error: "Rate limited" }), {
          status: 429,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (body.url === "https://docs.example.org/policy-denied" && !auth) {
        return new Response(JSON.stringify({ success: false, error: "Domain blocked by policy" }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            markdown: "## Ingestion\nScrapes public docs.\n## Storage\nWrites structured records.\n",
            metadata: { sourceURL: body.url, statusCode: 200, creditsUsed: auth ? 2 : 0 },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response("Not Found", { status: 404 });
  };

  const handler = createWorkerHandler({
    fetchImpl: mockFetch,
    loadPreset: async (id) => ({ ...makeValidScene(), id }),
  });

  // 1) Live UniProt protein routing (0 credits, X-Frame-Options: DENY, real X-UniProt-Release, 100% verbatim JSON quotes, uniprot:rest-api sourceTool)
  const rawUniProtJson = JSON.stringify(uniprotEntry);
  for (const proteinTarget of ["BRCA1", "protein:EGFR"]) {
    const res = await handler(
      new Request("https://opencutaway.test/api/cutaway", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: proteinTarget }),
      }),
    );
    assert.equal(res.status, 200, `Expected 200 for ${proteinTarget}`);
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    const scene = await res.json();
    assert.equal(scene.mode, "protein");
    assert.equal(scene.creditCost, 0);
    assert.equal(validateCutawayScene(scene).ok, true);
    assert.ok(scene.verificationBadge.includes("2026_04"), `Expected real X-UniProt-Release 2026_04, got: ${scene.verificationBadge}`);
    assert.ok(!scene.verificationBadge.includes("2026_11"), `Fabricated release from lastAnnotationUpdateDate leaked: ${scene.verificationBadge}`);
    for (const receipt of Object.values(scene.receipts)) {
      assert.equal(receipt.sourceTool, "uniprot:rest-api");
      assert.ok(
        rawUniProtJson.includes(receipt.verbatimQuote),
        `Expected verbatimQuote "${receipt.verbatimQuote}" to appear verbatim in UniProt JSON response`,
      );
    }
  }

  // 1b) Unreviewed TrEMBL accession & non-human species fallback must be rejected with 422
  const tremblRes = await handler(
    new Request("https://opencutaway.test/api/cutaway", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "A0A2R8Y644" }),
    }),
  );
  assert.equal(tremblRes.status, 422, "Expected unreviewed TrEMBL accession rejected with 422");

  const mouseRes = await handler(
    new Request("https://opencutaway.test/api/cutaway", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "protein:INS1" }),
    }),
  );
  assert.equal(mouseRes.status, 422, "Expected non-human Mus musculus fallback rejected with 422");

  // 1c) Public GitHub REST API telemetry is used consistently and attributed to github:rest-api (0 credits), NEVER Alexandria
  const ghRes = await handler(
    new Request("https://opencutaway.test/api/cutaway", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "octocat/Hello-World" }),
    }),
  );
  assert.equal(ghRes.status, 200);
  const ghScene = await ghRes.json();
  assert.equal(ghScene.creditCost, 0);
  assert.ok(!ghScene.verificationBadge.includes("Alexandria"), `GitHub API falsely attributed to Alexandria: ${ghScene.verificationBadge}`);
  assert.ok(Object.values(ghScene.receipts).every((r) => r.sourceTool === "firecrawl:/v2/scrape+github:rest-api"));

  // 1d) Keyless HTTP 403 policy denial must NEVER fall back to caller's paid X-Firecrawl-Key
  firecrawlCalls = 0;
  const deniedRes = await handler(
    new Request("https://opencutaway.test/api/cutaway", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Firecrawl-Key": "fc-should-not-spend",
      },
      body: JSON.stringify({ target: "https://docs.example.org/policy-denied" }),
    }),
  );
  assert.equal(deniedRes.status, 403);
  assert.equal(firecrawlCalls, 1, "HTTP 403 must not retry with caller X-Firecrawl-Key");

  // 1e) Explicit segmentsPayload on preset alias "NVDA" compiles supplied data instead of returning bundled FY2026 preset
  const overrideNvdaRes = await handler(
    new Request("https://opencutaway.test/api/cutaway", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target: "NVDA",
        profile: { companyKey: "NASDAQ_NVDA", displayNameEnglish: "NVIDIA Corporation" },
        segmentsPayload: {
          reportingCurrency: "USD",
          segmentGroups: [
            {
              title: "Revenue",
              metrics: [{ metricId: "CUSTOM_REV", metricName: "Custom Segment Revenue", isRollup: false, rollupMetrics: [] }],
            },
          ],
          data: [
            {
              periodId: "FY2025",
              periodType: "Annual",
              reportDate: "2025-01-26",
              fiscalYear: 2025,
              metricsValues: { CUSTOM_REV: 1_234_567 },
            },
          ],
        },
      }),
    }),
  );
  assert.equal(overrideNvdaRes.status, 200);
  const overrideNvdaScene = await overrideNvdaRes.json();
  assert.ok(overrideNvdaScene.title.includes("FY2025"), `Expected supplied FY2025 payload compiled, got: ${overrideNvdaScene.title}`);
  assert.ok(overrideNvdaScene.subtitle.includes("$1.23M"), `Expected supplied $1.23M revenue, got: ${overrideNvdaScene.subtitle}`);

  // 2) Direct segmentsPayload Fiscal compilation
  const fiscalRes = await handler(
    new Request("https://opencutaway.test/api/cutaway", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target: "ORPH",
        profile: { companyKey: "NASDAQ_ORPH", displayNameEnglish: "Orphan Corp" },
        segmentsPayload: {
          reportingCurrency: "USD",
          segmentGroups: [
            {
              title: "Revenue",
              metrics: [
                { metricId: "C1", metricName: "Cloud Revenue", isRollup: false, rollupMetrics: [] },
                { metricId: "C2", metricName: "Edge Revenue", isRollup: false, rollupMetrics: [] },
              ],
            },
          ],
          data: [
            {
              periodId: "FY2026",
              periodType: "Annual",
              reportDate: "2026-01-31",
              fiscalYear: 2026,
              metricsValues: { C1: 600_000_000, C2: 400_000_000 },
            },
          ],
        },
      }),
    }),
  );
  assert.equal(fiscalRes.status, 200);
  const fiscalScene = await fiscalRes.json();
  assert.equal(fiscalScene.mode, "ticker");
  assert.equal(validateCutawayScene(fiscalScene).ok, true);

  // 3) Keyless-first fallback: 429 on keyless retries once with X-Firecrawl-Key
  firecrawlCalls = 0;
  const fallbackRes = await handler(
    new Request("https://opencutaway.test/api/cutaway", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Firecrawl-Key": "fc-fallback-secret",
      },
      body: JSON.stringify({ target: "https://docs.example.org/fallback" }),
    }),
  );
  assert.equal(fallbackRes.status, 200);
  assert.equal(firecrawlCalls, 2, "Expected keyless attempt first followed by X-Firecrawl-Key fallback");
  const fallbackScene = await fallbackRes.json();
  assert.equal(fallbackScene.creditCost, 2);

  // 4) Per-IP 429 rate limit cannot be bypassed with X-Firecrawl-Key
  const rateHandler = createWorkerHandler({ fetchImpl: mockFetch });
  for (let i = 0; i < 20; i += 1) {
    const okRes = await rateHandler(
      new Request("https://opencutaway.test/api/cutaway", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "cf-connecting-ip": "203.0.113.42",
          "X-Firecrawl-Key": "fc-dummy-bypass-attempt",
        },
        body: JSON.stringify({ target: `https://docs.example.org/page-${i}` }),
      }),
    );
    assert.equal(okRes.status, 200, `Request ${i + 1} should succeed`);
  }
  const throttled = await rateHandler(
    new Request("https://opencutaway.test/api/cutaway", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "cf-connecting-ip": "203.0.113.42",
        "X-Firecrawl-Key": "fc-dummy-bypass-attempt",
      },
      body: JSON.stringify({ target: "https://docs.example.org/page-21" }),
    }),
  );
  assert.equal(throttled.status, 429);
  assert.equal(throttled.headers.get("retry-after"), "60");
});

function buildSolverEntriesAndMeasure(scene, cutawayEnabled) {
  const planeSpec = scene.cutawayPlane || { normal: [0, 0, -1], constant: 0.15 };
  const nArr = Array.isArray(planeSpec.normal) && planeSpec.normal.length === 3 ? planeSpec.normal : [0, 0, -1];
  const clipNormal = new THREE.Vector3(Number(nArr[0]) || 0, Number(nArr[1]) || 0, Number(nArr[2]) || 0);
  if (clipNormal.lengthSq() < 1e-6) clipNormal.set(0, 0, -1);
  clipNormal.normalize();
  const clipConstant = Number.isFinite(Number(planeSpec.constant)) ? Number(planeSpec.constant) : 0.15;

  const entries = [];
  for (const solid of scene.solids) {
    const [px, py, pz] = solid.position || [0, 0, 0];
    const [rdx, rdy, rdz] = solid.rotationDeg || [0, 0, 0];
    const rx = THREE.MathUtils.degToRad(Number(rdx) || 0);
    const ry = THREE.MathUtils.degToRad(Number(rdy) || 0);
    const rz = THREE.MathUtils.degToRad(Number(rdz) || 0);
    const geo = buildSolidGeometry(THREE, solid);
    const canSplit = solid.role === "shell" && Boolean(solid.clippable) && (solid.kind === "box" || solid.kind === "ball");
    let split = null;
    if (canSplit) {
      const worldCutNormal = clipNormal.clone().negate().normalize();
      const worldLevel = clipConstant - worldCutNormal.dot(new THREE.Vector3(px, py, pz));
      const invQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)).invert();
      const localCutNormal = worldCutNormal.clone().applyQuaternion(invQuat).normalize();
      const res = cutInTwo(THREE, geo, localCutNormal, worldLevel);
      if (res.backGeo && res.frontGeo) split = res;
    }

    if (split) {
      const makeHalf = (halfGeo) => {
        const holder = new THREE.Group();
        holder.position.set(px, py, pz);
        const rot = new THREE.Group();
        rot.rotation.set(rx, ry, rz);
        const mesh = new THREE.Mesh(halfGeo);
        rot.add(mesh);
        holder.add(rot);
        holder.updateMatrixWorld(true);
        return { holder, mesh };
      };
      const back = makeHalf(split.backGeo);
      const front = makeHalf(split.frontGeo);
      const backBaseBox = new THREE.Box3().setFromObject(back.mesh);
      const frontBaseBox = new THREE.Box3().setFromObject(front.mesh);
      entries.push({
        solid,
        isSplitShell: true,
        backHolder: back.holder,
        frontHolder: front.holder,
        meshBack: back.mesh,
        meshFront: front.mesh,
        baseBox: backBaseBox.clone().union(frontBaseBox),
        backBaseBox,
        frontBaseBox,
      });
    } else {
      const holder = new THREE.Group();
      holder.position.set(px, py, pz);
      holder.rotation.set(rx, ry, rz);
      const mesh = new THREE.Mesh(geo);
      holder.add(mesh);
      holder.updateMatrixWorld(true);
      entries.push({
        solid,
        isSplitShell: false,
        holder,
        mesh,
        baseBox: new THREE.Box3().setFromObject(mesh),
      });
    }
  }

  computeExplodePlan(THREE, entries, scene);

  // Move to t = 1 ("100% Apart")
  for (const entry of entries) {
    const [px, py, pz] = entry.solid.position || [0, 0, 0];
    if (entry.isSplitShell) {
      entry.backHolder.position.set(px + entry.backAway.x, py + entry.backAway.y, pz + entry.backAway.z);
      entry.frontHolder.position.set(px + entry.frontAway.x, py + entry.frontAway.y, pz + entry.frontAway.z);
      entry.backHolder.updateMatrixWorld(true);
      entry.frontHolder.updateMatrixWorld(true);
    } else {
      entry.holder.position.set(px + entry.away.x, py + entry.away.y, pz + entry.away.z);
      entry.holder.updateMatrixWorld(true);
    }
  }

  return measureActiveOverlaps(THREE, entries, cutawayEnabled);
}

test("V2 explode-solver produces watertight cutInTwo caps and zero 3D overlaps at t=1 across all presets and compiled scenes", () => {
  // 1) cutInTwo produces non-empty closed halves on BoxGeometry and SphereGeometry
  for (const geo of [new THREE.BoxGeometry(4, 2, 3), new THREE.SphereGeometry(2, 24, 18)]) {
    const { backGeo, frontGeo } = cutInTwo(THREE, geo, new THREE.Vector3(0, 0, 1), 0.15);
    assert.ok(backGeo && backGeo.getAttribute("position").count >= 12, "Expected closed backGeo triangles");
    assert.ok(frontGeo && frontGeo.getAttribute("position").count >= 12, "Expected closed frontGeo triangles");
    geo.dispose();
    backGeo.dispose();
    frontGeo.dispose();
  }

  // 2) Zero overlaps at t=1 for BOTH Cutaway Plane ON and OFF across all 3 presets + all 3 compilers
  const presetsDir = path.join(REPO_ROOT, "public", "presets");
  const scenesToCheck = [
    ["preset:firecrawl-repo", JSON.parse(fs.readFileSync(path.join(presetsDir, "firecrawl-repo.json"), "utf8"))],
    ["preset:nvda", JSON.parse(fs.readFileSync(path.join(presetsDir, "nvda.json"), "utf8"))],
    ["preset:tp53", JSON.parse(fs.readFileSync(path.join(presetsDir, "tp53.json"), "utf8"))],
    [
      "compiled:README.md",
      compileRepoOrUrlScene({
        url: "https://github.com/PeiSaiYong/opencutaway",
        markdown: fs.readFileSync(path.join(REPO_ROOT, "README.md"), "utf8"),
        observedAt: "2026-12-15T00:00:00Z",
      }),
    ],
    [
      "compiled:fiscal-nvda",
      compileFiscalSegmentsScene({
        ticker: "NVDA",
        profile: { companyKey: "NASDAQ_NVDA", displayNameEnglish: "NVIDIA Corporation", cik: "1045810" },
        segmentsPayload: {
          reportingCurrency: "USD",
          segmentGroups: [
            {
              title: "Revenue",
              metrics: [
                {
                  metricId: "DC",
                  metricName: "Data Center Revenue",
                  isRollup: true,
                  rollupMetrics: [
                    { metricId: "HS", metricLabel: "Hyperscale Revenue" },
                    { metricId: "AC", metricLabel: "AI Clouds Revenue" },
                  ],
                },
                { metricId: "HS", metricName: "Hyperscale Revenue", isRollup: false },
                { metricId: "AC", metricName: "AI Clouds Revenue", isRollup: false },
                { metricId: "GM", metricName: "Gaming Revenue", isRollup: false },
                { metricId: "AU", metricName: "Automotive Revenue", isRollup: false },
              ],
            },
          ],
          data: [
            {
              periodId: "FY2026",
              periodType: "Annual",
              reportDate: "2026-01-25",
              fiscalYear: 2026,
              metricsValues: { DC: 193e9, HS: 123e9, AC: 70e9, GM: 16e9, AU: 2.3e9 },
            },
          ],
        },
        observedAt: "2026-12-15T00:00:00Z",
      }),
    ],
    [
      "compiled:protein-multi",
      compileProteinScene({
        protein: "DYN1",
        uniprotMarkdown: [
          "# DYN1 (Q77777, DYN1_HUMAN), Homo sapiens",
          "Multi-organelle test protein.",
          "",
          "Subcellular location",
          "- Cytoplasm. Experimental [pmid:10000001]",
          "- Nucleus. Experimental [pmid:10000002]",
          "- Nucleolus. Experimental [pmid:10000003]",
          "- Mitochondrion. Experimental [pmid:10000004]",
          "- Endoplasmic reticulum. Experimental [pmid:10000005]",
          "- Note: Transient stress localization reported in vitro. No evidence tag",
          "",
          "Source: https://www.uniprot.org/uniprotkb/Q77777/entry. Protein data from UniProtKB/Swiss-Prot release 2026_04.",
        ].join("\n"),
        observedAt: "2026-12-15T00:00:00Z",
      }),
    ],
  ];

  for (const [name, scene] of scenesToCheck) {
    assert.equal(validateCutawayScene(scene).ok, true, `${name} failed CutawayScene schema validation`);
    for (const cutawayEnabled of [true, false]) {
      const report = buildSolverEntriesAndMeasure(scene, cutawayEnabled);
      assert.equal(
        report.count,
        0,
        `${name} (cutawayEnabled=${cutawayEnabled}) had ${report.count} overlaps at t=1: ${JSON.stringify(report.pairs)}`,
      );
    }
  }
});

test("Astra Check #1 regressions: boilerplate H2 grouping, tilde fences, Fiscal duplicate/income guards, and 0% TP53 vertex clearance", () => {
  // 1) Filtering boilerplate H2 ("## Resources") must NEVER attach its H3 ("### Client SDK") to prior "## Install"
  const boilerplateRes = compileRepoOrUrlScene({
    url: "https://docs.example.org/sdk",
    markdown: "## Install\nDownload the package.\n## Resources\n### Client SDK\nGet the library from npm.\n",
    observedAt: "2026-12-15T00:00:00Z",
  });
  for (const r of Object.values(boilerplateRes.receipts)) {
    assert.ok(
      !r.sourcePath.includes("Install > Client SDK"),
      `Boilerplate parent filtering mis-parented H3: ${r.sourcePath}`,
    );
  }

  // 2) Tilde-fenced ~~~md example bullets must never be extracted as real bullet cores
  const tildeScene = compileRepoOrUrlScene({
    url: "https://docs.example.org/examples",
    markdown: [
      "## Formatting Guide",
      "Write markdown cleanly with standard fences.",
      "~~~md",
      "- **Fake Core Alpha**: Example bullet inside a tilde code fence.",
      "- **Fake Core Beta**: Second example bullet inside a tilde code fence.",
      "~~~",
    ].join("\n"),
    observedAt: "2026-12-15T00:00:00Z",
  });
  assert.equal(tildeScene.solids.length, 1, "Tilde-fenced example bullets must not emit synthetic cores");

  // 3) Duplicate financial metricId must throw 422 instead of double-counting revenue
  assert.throws(
    () =>
      compileFiscalSegmentsScene({
        ticker: "DUP",
        profile: { companyKey: "NASDAQ_DUP", displayNameEnglish: "Duplicate Corp" },
        segmentsPayload: {
          segmentGroups: [
            {
              title: "Revenue",
              metrics: [
                { metricId: "rt", metricName: "Services Revenue", isRollup: false, rollupMetrics: [] },
                { metricId: "rt", metricName: "Services Revenue", isRollup: false, rollupMetrics: [] },
              ],
            },
          ],
          data: [
            { periodId: "FY2025", periodType: "Annual", reportDate: "2025-12-31", fiscalYear: 2025, metricsValues: { rt: 1_234_567 } },
          ],
        },
        observedAt: "2026-12-15T00:00:00Z",
      }),
    (err) => err.status === 422 && /Duplicate/i.test(err.message),
  );

  // 4) Operating Income-only payload must throw 422 instead of labeling operating income as Revenue
  assert.throws(
    () =>
      compileFiscalSegmentsScene({
        ticker: "OPINC",
        profile: { companyKey: "NASDAQ_OPINC", displayNameEnglish: "Operating Income Only Corp" },
        segmentsPayload: {
          segmentGroups: [
            {
              title: "Operating Income",
              metrics: [{ metricId: "op1", metricName: "Retail Operating Income", isRollup: false, rollupMetrics: [] }],
            },
          ],
          data: [
            { periodId: "FY2025", periodType: "Annual", reportDate: "2025-12-31", fiscalYear: 2025, metricsValues: { op1: 500_000_000 } },
          ],
        },
        observedAt: "2026-12-15T00:00:00Z",
      }),
    (err) => err.status === 422,
  );

  // 5) 0% Together TP53 preset + compileProteinScene: zero ER/mito/centrosome/isoform vertices inside nuclear envelope ellipsoid, and all strictly inside cytoplasm ellipsoid
  const tp53Preset = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "public", "presets", "tp53.json"), "utf8"));
  const compiledProtein = compileProteinScene({
    protein: "DYN1",
    uniprotMarkdown: [
      "# DYN1 (Q77777, DYN1_HUMAN), Homo sapiens",
      "Multi-organelle clearance test.",
      "Subcellular location",
      "- Cytoplasm. Experimental [pmid:10000001]",
      "- Nucleus. Experimental [pmid:10000002]",
      "- Mitochondrion. Experimental [pmid:10000003]",
      "- Endoplasmic reticulum. Experimental [pmid:10000004]",
      "- Centrosome. Experimental [pmid:10000005]",
      "- Note: Untagged note. No evidence tag",
    ].join("\n"),
    observedAt: "2026-12-15T00:00:00Z",
  });

  for (const [label, scene] of [
    ["preset:tp53", tp53Preset],
    ["compiled:protein", compiledProtein],
  ]) {
    const cyto = scene.solids.find((s) => /cytoplasm/i.test(s.id));
    const nuc = scene.solids.find((s) => /nuclear-envelope/i.test(s.id));
    assert.ok(cyto && nuc, `${label}: missing cytoplasm or nuclear shell`);

    const [cx, cy, cz] = cyto.position;
    const [crx, cry, crz] = cyto.size;
    const [nx, ny, nz] = nuc.position;
    const [nrx, nry, nrz] = nuc.size;

    for (const solid of scene.solids) {
      if (solid === cyto || solid === nuc || /chromatin|pml/i.test(solid.id)) continue;
      const geo = buildSolidGeometry(THREE, solid);
      const mesh = new THREE.Mesh(geo);
      mesh.position.set(...solid.position);
      const [rx, ry, rz] = (solid.rotationDeg || [0, 0, 0]).map((d) => THREE.MathUtils.degToRad(d));
      mesh.rotation.set(rx, ry, rz);
      mesh.updateMatrixWorld(true);
      const posAttr = geo.getAttribute("position");
      const v = new THREE.Vector3();
      let insideNuc = 0;
      let outsideCyto = 0;
      for (let i = 0; i < posAttr.count; i += 1) {
        v.fromBufferAttribute(posAttr, i).applyMatrix4(mesh.matrixWorld);
        const dn = ((v.x - nx) / nrx) ** 2 + ((v.y - ny) / nry) ** 2 + ((v.z - nz) / nrz) ** 2;
        if (dn <= 1.0) insideNuc += 1;
        const dc = ((v.x - cx) / crx) ** 2 + ((v.y - cy) / cry) ** 2 + ((v.z - cz) / crz) ** 2;
        if (dc > 1.0 + 1e-3) outsideCyto += 1;
      }
      geo.dispose();
      assert.equal(insideNuc, 0, `${label}: ${solid.id} had ${insideNuc} vertices inside nuclear envelope at t=0`);
      assert.equal(outsideCyto, 0, `${label}: ${solid.id} had ${outsideCyto} vertices protruding outside cytoplasm at t=0`);
    }
  }
});

test("Astra Check #2 regressions: X-axis split-shell overlap, Margin Lending Revenue, Expenses guard, UniProt primary-gene/P2RY12/isoform provenance, and Markdown edge cases", async () => {
  // 1) explode-solver: two box shells at X=±2.025 with explodeAxis [1,0,0] and Cutaway OFF must have 0 overlaps at t=1
  const xStackScene = {
    schemaVersion: "1.0",
    id: "x-stack-regression",
    mode: "repo",
    title: "X-Axis Split Shell Regression",
    subtitle: "Tests front-cover isOuterBack: false collision response.",
    target: "https://example.org/x-stack",
    verificationBadge: "Keyless /v2/scrape - Verified",
    creditCost: 0,
    explodeAxis: [1, 0, 0],
    cutawayPlane: { normal: [0, 0, -1], constant: 0 },
    camera: { distance: 13.5, azimuthDeg: 38, elevationDeg: 26 },
    groups: [
      { id: "g1", label: "Left Shell", explodeOffset: [-2, 0, 0], order: 1 },
      { id: "g2", label: "Right Shell", explodeOffset: [2, 0, 0], order: 2 },
    ],
    solids: [
      { id: "sh1", groupId: "g1", kind: "box", label: "Shell 1", role: "shell", evidenceTier: "verified", position: [-2.025, 0, 0], size: [4, 2, 3], color: "#10b981", opacity: 0.3, clippable: true, receiptId: "r1" },
      { id: "c1", groupId: "g1", kind: "box", label: "Core 1", role: "core", evidenceTier: "verified", position: [-2.025, 0, 0], size: [2, 1, 2], color: "#f97316", opacity: 0.95, clippable: false, receiptId: "r1" },
      { id: "sh2", groupId: "g2", kind: "box", label: "Shell 2", role: "shell", evidenceTier: "verified", position: [2.025, 0, 0], size: [4, 2, 3], color: "#38bdf8", opacity: 0.3, clippable: true, receiptId: "r2" },
      { id: "c2", groupId: "g2", kind: "box", label: "Core 2", role: "core", evidenceTier: "verified", position: [2.025, 0, 0], size: [2, 1, 2], color: "#f59e0b", opacity: 0.95, clippable: false, receiptId: "r2" },
    ],
    receipts: {
      r1: { id: "r1", title: "Left", badge: "Test", evidenceTier: "verified", sourceTool: "test", sourceUrl: "https://example.org/x-stack#1", sourcePath: "x", verbatimQuote: "Left shell.", metrics: [], observedAt: "2026-12-15T00:00:00Z" },
      r2: { id: "r2", title: "Right", badge: "Test", evidenceTier: "verified", sourceTool: "test", sourceUrl: "https://example.org/x-stack#2", sourcePath: "x", verbatimQuote: "Right shell.", metrics: [], observedAt: "2026-12-15T00:00:00Z" },
    },
  };
  assert.equal(buildSolverEntriesAndMeasure(xStackScene, false).count, 0);
  assert.equal(buildSolverEntriesAndMeasure(xStackScene, true).count, 0);

  // 2) Financial: "Margin Lending Revenue" is preserved under Revenue and Operating Expenses never replace it
  const brokerScene = compileFiscalSegmentsScene({
    ticker: "BRKR",
    profile: { companyKey: "NASDAQ_BRKR", displayNameEnglish: "Brokerage Corp" },
    segmentsPayload: {
      segmentGroups: [
        {
          title: "Revenue",
          metrics: [
            { metricId: "TR", metricName: "Trading Revenue", isRollup: false },
            { metricId: "ML", metricName: "Margin Lending Revenue", isRollup: false },
          ],
        },
        {
          title: "Operating Expenses",
          metrics: [
            { metricId: "RD", metricName: "Research and Development", isRollup: false },
            { metricId: "AD", metricName: "Administration", isRollup: false },
          ],
        },
      ],
      data: [
        {
          periodId: "FY2025",
          periodType: "Annual",
          reportDate: "2025-12-31",
          fiscalYear: 2025,
          metricsValues: { TR: 6_000_000, ML: 4_000_000, RD: 6_000_000, AD: 4_000_000 },
        },
      ],
    },
    observedAt: "2026-12-15T00:00:00Z",
  });
  assert.equal(brokerScene.solids.length, 2);
  assert.ok(brokerScene.subtitle.includes("$10.00M"), `Expected $10.00M total, got: ${brokerScene.subtitle}`);

  const marginOnlyWithExpenses = compileFiscalSegmentsScene({
    ticker: "BRKR2",
    profile: { companyKey: "NASDAQ_BRKR2", displayNameEnglish: "Margin Broker Corp" },
    segmentsPayload: {
      segmentGroups: [
        {
          title: "Revenue",
          metrics: [{ metricId: "ML", metricName: "Margin Lending Revenue", isRollup: false }],
        },
        {
          title: "Operating Expenses",
          metrics: [
            { metricId: "RD", metricName: "Research and Development", isRollup: false },
            { metricId: "AD", metricName: "Administration", isRollup: false },
          ],
        },
      ],
      data: [
        {
          periodId: "FY2025",
          periodType: "Annual",
          reportDate: "2025-12-31",
          fiscalYear: 2025,
          metricsValues: { ML: 4_000_000, RD: 6_000_000, AD: 4_000_000 },
        },
      ],
    },
    observedAt: "2026-12-15T00:00:00Z",
  });
  assert.equal(marginOnlyWithExpenses.solids.length, 1);
  assert.ok(marginOnlyWithExpenses.subtitle.includes("$4.00M"), `Expenses leaked as revenue: ${marginOnlyWithExpenses.subtitle}`);

  // 3) UniProt: primary gene MST1 outranks synonym STK4; accession-shaped symbol P2RY12 falls back to search; isoform ring cites ONLY isoform quotes
  const mstFetch = async (url) => {
    const u = String(url);
    if (u.includes("/uniprotkb/P2RY12.json")) {
      return new Response("Not Found", { status: 404 });
    }
    if (u.includes("P2RY12")) {
      return new Response(
        JSON.stringify({
          results: [
            {
              entryType: "UniProtKB reviewed (Swiss-Prot)",
              primaryAccession: "Q9H244",
              uniProtkbId: "P2Y12_HUMAN",
              genes: [{ geneName: { value: "P2RY12" } }],
              organism: { scientificName: "Homo sapiens", taxonId: 9606 },
              comments: [{ commentType: "SUBCELLULAR LOCATION", subcellularLocations: [{ location: { value: "Cell membrane", evidences: [{ evidenceCode: "ECO:0000269", source: "PubMed", id: "111" }] } }] }],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json", "X-UniProt-Release": "2026_04" } },
      );
    }
    return new Response(
      JSON.stringify({
        results: [
          {
            entryType: "UniProtKB reviewed (Swiss-Prot)",
            primaryAccession: "Q13043",
            uniProtkbId: "STK4_HUMAN",
            genes: [{ geneName: { value: "STK4" }, synonyms: [{ value: "MST1" }] }],
            organism: { scientificName: "Homo sapiens", taxonId: 9606 },
            comments: [{ commentType: "SUBCELLULAR LOCATION", subcellularLocations: [{ location: { value: "Cytoplasm", evidences: [{ evidenceCode: "ECO:0000269" }] } }] }],
          },
          {
            entryType: "UniProtKB reviewed (Swiss-Prot)",
            primaryAccession: "P26927",
            uniProtkbId: "HGFL_HUMAN",
            genes: [{ geneName: { value: "MST1" } }],
            organism: { scientificName: "Homo sapiens", taxonId: 9606 },
            comments: [
              {
                commentType: "SUBCELLULAR LOCATION",
                subcellularLocations: [
                  { location: { value: "Cell membrane", evidences: [{ evidenceCode: "ECO:0000269" }] } },
                  { location: { value: "Golgi apparatus membrane", evidences: [] } },
                ],
              },
              {
                commentType: "SUBCELLULAR LOCATION",
                molecule: "Isoform 2",
                subcellularLocations: [{ location: { value: "Secreted", evidences: [] } }],
              },
            ],
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json", "X-UniProt-Release": "2026_04" } },
    );
  };

  const mstFetched = await fetchUniProtMarkdown("protein:MST1", { fetchImpl: mstFetch });
  assert.equal(mstFetched.accession, "P26927", "Primary gene MST1 must outrank synonym STK4");
  const mstScene = compileProteinScene({
    protein: mstFetched.protein,
    uniprotMarkdown: mstFetched.uniprotMarkdown,
    rawEntries: mstFetched.rawEntries,
    releaseTag: mstFetched.releaseTag,
    sourceTool: "uniprot:rest-api",
    observedAt: "2026-12-15T00:00:00Z",
    creditCost: 0,
  });
  const isoReceipt = mstScene.receipts["rcpt-ring-unverified-isoforms"];
  assert.ok(isoReceipt, "Expected isoform unverified ring");
  assert.equal(isoReceipt.verbatimQuote, "Secreted", `Isoform ring must not cite general Golgi note, got: ${isoReceipt.verbatimQuote}`);

  const p2ryFetched = await fetchUniProtMarkdown("protein:P2RY12", { fetchImpl: mstFetch });
  assert.equal(p2ryFetched.accession, "Q9H244", "Accession-shaped gene symbol P2RY12 must fall back to search");

  // 4) Markdown: 1-char H2 ("## R"), H4 never displacing H3 ("### Python"), and 4-space indented "    ~~~" never opening a fence
  const rLangScene = compileRepoOrUrlScene({
    url: "https://docs.example.org/langs",
    markdown: "## Python\nInstall the wheel.\n## R\n### CRAN\nInstall the R package.\n",
    observedAt: "2026-12-15T00:00:00Z",
  });
  const cranReceipt = Object.values(rLangScene.receipts).find((r) => r.title === "CRAN");
  assert.ok(cranReceipt?.sourcePath.includes("R > CRAN"), `Expected R > CRAN, got: ${cranReceipt?.sourcePath}`);
  assert.ok(!cranReceipt?.sourcePath.includes("Python > CRAN"));

  const h4Scene = compileRepoOrUrlScene({
    url: "https://docs.example.org/formats",
    markdown: "## Formats\n### JavaScript\n#### Node\nUse NPM.\n### Python\nUse pip.\n",
    observedAt: "2026-12-15T00:00:00Z",
  });
  const h4Titles = Object.values(h4Scene.receipts).map((r) => r.title);
  assert.ok(h4Titles.includes("JavaScript") && h4Titles.includes("Python"), `H4 displaced genuine H3 sibling: ${h4Titles.join(", ")}`);

  const indentedTildeScene = compileRepoOrUrlScene({
    url: "https://docs.example.org/deploy",
    markdown: "## Setup\nIntro.\n\n    ~~~\n\n## Deploy\n### Cloud\nRun production.\n",
    observedAt: "2026-12-15T00:00:00Z",
  });
  const deployTitles = Object.values(indentedTildeScene.receipts).map((r) => r.title);
  assert.ok(deployTitles.includes("Deploy") && deployTitles.includes("Cloud"), `4-space indented ~~~ suppressed subsequent sections: ${deployTitles.join(", ")}`);
});
