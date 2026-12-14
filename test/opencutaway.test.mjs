import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
