import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { startLocalServer } from '../src/server.mjs';

const require = createRequire(import.meta.url);

function loadPlaywright() {
  for (const pkg of ['playwright-core', 'playwright']) {
    try {
      return require(pkg);
    } catch {
      // Try next package name
    }
  }
  console.error(
    'Unable to resolve playwright-core or playwright. Install playwright-core (e.g. npm install --no-save playwright-core) or set NODE_PATH to a directory containing playwright-core.'
  );
  process.exit(1);
}

const { chromium, webkit } = loadPlaywright();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const PRESETS_DIR = path.join(REPO_ROOT, 'public', 'presets');
const SCREENSHOT_DIR = process.env.OPENCUTAWAY_SCREENSHOT_DIR
  ? path.resolve(process.env.OPENCUTAWAY_SCREENSHOT_DIR)
  : path.join(REPO_ROOT, '.qa-screenshots');

const PRESET_FILES = {
  'firecrawl-repo': 'firecrawl-repo.json',
  nvda: 'nvda.json',
  tp53: 'tp53.json',
};

function loadPresetJson(key) {
  const filePath = path.join(PRESETS_DIR, PRESET_FILES[key]);
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function computePositionSpread(positionsMap) {
  const coords = Object.values(positionsMap || {});
  assert.ok(coords.length >= 2, 'Expected at least 2 solids to measure explode spread');
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (const [x, y, z] of coords) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  return Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
}

async function waitForScene(page, expectedSceneId, expectedSolidCount) {
  await page.waitForFunction(
    ({ id, count }) => {
      const s = window.__OPENCUTAWAY_STATE__;
      return Boolean(s && s.sceneId === id && s.solidCount === count);
    },
    { id: expectedSceneId, count: expectedSolidCount },
    { timeout: 15000 }
  );
  // Wait two animation frames so WebGL / Canvas2D renders cleanly
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      })
  );
}

async function checkCanvasNonBlank(page) {
  const stats = await page.evaluate(() => {
    const glCanvas = document.getElementById('cutaway-canvas');
    const fbCanvas = document.getElementById('fallback-canvas');
    const active = glCanvas && !glCanvas.hidden ? glCanvas : fbCanvas;
    if (!active) return { ok: false, reason: 'No active canvas found' };

    const rect = active.getBoundingClientRect();
    if (rect.width < 100 || rect.height < 100) {
      return { ok: false, reason: `Canvas too small: ${rect.width}x${rect.height}` };
    }

    const sampleW = 160;
    const sampleH = 100;
    const off = document.createElement('canvas');
    off.width = sampleW;
    off.height = sampleH;
    const ctx = off.getContext('2d');
    ctx.drawImage(active, 0, 0, sampleW, sampleH);
    const data = ctx.getImageData(0, 0, sampleW, sampleH).data;

    let visiblePixels = 0;
    let brightPixels = 0;
    const colorBuckets = new Set();

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const a = data[i + 3];
      if (a > 12 && (r > 18 || g > 22 || b > 30)) {
        visiblePixels++;
        if (r + g + b > 180) brightPixels++;
        colorBuckets.add(`${r >> 5}-${g >> 5}-${b >> 5}`);
      }
    }

    return {
      ok: visiblePixels >= 120 && colorBuckets.size >= 4,
      canvasId: active.id,
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      visiblePixels,
      brightPixels,
      distinctBuckets: colorBuckets.size,
    };
  });

  assert.ok(
    stats.ok,
    `Canvas appears blank or flat: ${JSON.stringify(stats)}`
  );
  return stats;
}

async function assertNoHorizontalOverflow(page, label) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    bodyScrollWidth: document.body.scrollWidth,
  }));
  assert.ok(
    metrics.scrollWidth <= metrics.innerWidth,
    `${label}: horizontal overflow detected (scrollWidth=${metrics.scrollWidth}, innerWidth=${metrics.innerWidth})`
  );
  return metrics;
}

async function assertSolidReceiptMatches(page, preset, solidId, expectedTierText) {
  const solid = preset.solids.find((s) => s.id === solidId);
  assert.ok(solid, `Missing solid ${solidId} in preset ${preset.id}`);
  const receipt = preset.receipts[solid.receiptId];
  assert.ok(receipt, `Missing receipt ${solid.receiptId} for solid ${solidId}`);

  const btn = page.locator(`#layer-strip button[data-solid-id="${solidId}"]`);
  await btn.waitFor({ state: 'visible', timeout: 10000 });
  await btn.click();

  await page.waitForFunction(
    (id) => window.__OPENCUTAWAY_STATE__?.selectedSolidId === id,
    solidId,
    { timeout: 5000 }
  );

  const ui = await page.evaluate(() => ({
    quote: document.getElementById('receipt-quote')?.textContent?.trim() || '',
    path: document.getElementById('receipt-path')?.textContent?.trim() || '',
    href: document.getElementById('receipt-link')?.getAttribute('href') || '',
    tierText: document.getElementById('receipt-tier-text')?.textContent?.trim() || '',
    solidLabel: document.getElementById('receipt-solid-label')?.textContent?.trim() || '',
  }));

  assert.equal(ui.solidLabel, solid.label, `Solid label mismatch for ${solidId}`);
  assert.equal(ui.path, receipt.sourcePath, `Receipt path mismatch for ${solidId}`);
  assert.equal(ui.quote, receipt.verbatimQuote, `Receipt quote mismatch for ${solidId}`);
  assert.ok(ui.href.startsWith('https://'), `Receipt link must start with https:// (got ${ui.href})`);
  assert.equal(ui.href, receipt.sourceUrl, `Receipt link URL mismatch for ${solidId}`);
  if (expectedTierText) {
    assert.equal(ui.tierText, expectedTierText, `Receipt tier mismatch for ${solidId}`);
  }
}

async function dragExplodeSlider(page, targetPct) {
  const slider = page.locator('#explode-slider');
  const box = await slider.boundingBox();
  assert.ok(box && box.width > 20, 'Explode slider bounding box unavailable');

  // Drag pointer from center to exact target ratio along the slider track
  const y = box.y + box.height / 2;
  const clampedRatio = Math.min(1, Math.max(0, targetPct / 100));
  // Inset slightly so clicks hit inside the slider track in both Chromium and WebKit
  const trackLeft = box.x + 6;
  const trackRight = box.x + box.width - 6;
  const targetX = trackLeft + (trackRight - trackLeft) * clampedRatio;

  await page.mouse.move(box.x + box.width * 0.5, y);
  await page.mouse.down();
  await page.mouse.move(targetX, y, { steps: 12 });
  await page.mouse.up();

  // If engine thumb width causes slight offset from exact 0 or 85, nudge with native input event
  const current = await page.evaluate(() => window.__OPENCUTAWAY_STATE__.explodePct);
  if (Math.abs(current - targetPct) > 4) {
    await slider.evaluate((el, val) => {
      el.value = String(val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, targetPct);
  }

  await page.evaluate(
    () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      })
  );
  return page.evaluate(() => window.__OPENCUTAWAY_STATE__);
}

async function runBrowserSuite(engineName, launcher, baseUrl, presets) {
  const browser = await launcher.launch({ headless: true });
  const summary = {
    engine: engineName,
    rendererMode: null,
    desktopOverflow: null,
    mobileOverflow: null,
    explodeSpreadDelta: null,
    cutawaySequence: [],
    canvasStats: {},
    screenshots: [],
  };

  try {
    // 1. Desktop 1440x900
    const desktopCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
    });
    const page = await desktopCtx.newPage();

    const consoleErrors = [];
    const pageErrors = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err instanceof Error ? err.message : String(err));
    });

    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await waitForScene(page, presets['firecrawl-repo'].id, presets['firecrawl-repo'].solids.length);

    const initialState = await page.evaluate(() => window.__OPENCUTAWAY_STATE__);
    assert.ok(initialState.solidCount >= 5, `${engineName}: expected solidCount >= 5, got ${initialState.solidCount}`);
    summary.rendererMode = initialState.rendererMode;

    summary.desktopOverflow = await assertNoHorizontalOverflow(page, `${engineName} desktop`);
    summary.canvasStats.repo = await checkCanvasNonBlank(page);

    const initialTitle = await page.locator('#scene-title').textContent();
    assert.equal(initialTitle.trim(), presets['firecrawl-repo'].title);

    // Check a specific layer receipt on firecrawl/firecrawl
    await assertSolidReceiptMatches(page, presets['firecrawl-repo'], 'fc-interact-core', 'Verified');

    // Capture Repo desktop screenshot (Chromium + WebKit)
    if (engineName === 'chromium') {
      const out = path.join(SCREENSHOT_DIR, 'qa_chromium_repo_desktop.png');
      await page.screenshot({ path: out, fullPage: false });
      summary.screenshots.push(out);
    } else if (engineName === 'webkit') {
      const out = path.join(SCREENSHOT_DIR, 'qa_webkit_repo_desktop.png');
      await page.screenshot({ path: out, fullPage: false });
      summary.screenshots.push(out);
    }

    // 3. Explode slider drag: 0 -> 85 and measure world position spread increase > 1.0
    const stateAt0 = await dragExplodeSlider(page, 0);
    assert.ok(stateAt0.explodePct <= 5, `${engineName}: expected explodePct near 0, got ${stateAt0.explodePct}`);
    const spread0 = computePositionSpread(stateAt0.solidWorldPositions);

    const stateAt85 = await dragExplodeSlider(page, 85);
    assert.ok(stateAt85.explodePct >= 75, `${engineName}: expected explodePct near 85, got ${stateAt85.explodePct}`);
    const spread85 = computePositionSpread(stateAt85.solidWorldPositions);

    const spreadDelta = Number((spread85 - spread0).toFixed(4));
    assert.ok(
      spreadDelta > 1.0,
      `${engineName}: expected explode spread delta > 1.0, got ${spreadDelta} (spread0=${spread0}, spread85=${spread85})`
    );
    summary.explodeSpreadDelta = spreadDelta;

    // Reset slider to 72 for subsequent clean visual shots
    await dragExplodeSlider(page, 72);

    // 4. Cutaway toggle: ON -> OFF -> ON
    const cutawayBtn = page.locator('#cutaway-toggle');
    const getCutawaySnapshot = async () => ({
      ariaPressed: await cutawayBtn.getAttribute('aria-pressed'),
      label: (await page.locator('#cutaway-state-text').textContent())?.trim(),
      stateEnabled: await page.evaluate(() => window.__OPENCUTAWAY_STATE__.cutawayEnabled),
    });

    const snapOn1 = await getCutawaySnapshot();
    assert.equal(snapOn1.ariaPressed, 'true');
    assert.equal(snapOn1.label, 'ON');
    assert.equal(snapOn1.stateEnabled, true);

    await cutawayBtn.click();
    const snapOff = await getCutawaySnapshot();
    assert.equal(snapOff.ariaPressed, 'false');
    assert.equal(snapOff.label, 'OFF');
    assert.equal(snapOff.stateEnabled, false);

    await cutawayBtn.click();
    const snapOn2 = await getCutawaySnapshot();
    assert.equal(snapOn2.ariaPressed, 'true');
    assert.equal(snapOn2.label, 'ON');
    assert.equal(snapOn2.stateEnabled, true);

    summary.cutawaySequence = [snapOn1.stateEnabled, snapOff.stateEnabled, snapOn2.stateEnabled];

    // 2 & 5. Switch to NVDA FY26 preset, verify title, solid count, canvas, and click Hyperscale inner core
    await page.locator('.preset-btn[data-preset="nvda"]').click();
    await waitForScene(page, presets.nvda.id, presets.nvda.solids.length);
    assert.equal((await page.locator('#scene-title').textContent()).trim(), presets.nvda.title);
    summary.canvasStats.nvda = await checkCanvasNonBlank(page);
    await assertSolidReceiptMatches(page, presets.nvda, 'nvda-hyperscale-core', 'Verified');

    if (engineName === 'chromium') {
      const out = path.join(SCREENSHOT_DIR, 'qa_chromium_nvda_desktop.png');
      await page.screenshot({ path: out, fullPage: false });
      summary.screenshots.push(out);
    }

    // Switch to TP53 Cell preset, verify title, solid count, canvas, click Mitochondrion AND Isoform Ring
    await page.locator('.preset-btn[data-preset="tp53"]').click();
    await waitForScene(page, presets.tp53.id, presets.tp53.solids.length);
    assert.equal((await page.locator('#scene-title').textContent()).trim(), presets.tp53.title);
    summary.canvasStats.tp53 = await checkCanvasNonBlank(page);

    await assertSolidReceiptMatches(page, presets.tp53, 'tp53-mitochondrion', 'Experimental');
    await assertSolidReceiptMatches(page, presets.tp53, 'tp53-isoform-ring', 'No Evidence Tag - Unverified');

    if (engineName === 'chromium') {
      const out = path.join(SCREENSHOT_DIR, 'qa_chromium_tp53_desktop.png');
      await page.screenshot({ path: out, fullPage: false });
      summary.screenshots.push(out);
    }

    assert.deepEqual(consoleErrors, [], `${engineName} desktop console errors: ${consoleErrors.join(' | ')}`);
    assert.deepEqual(pageErrors, [], `${engineName} desktop page errors: ${pageErrors.join(' | ')}`);

    // 5b. Regression check: schema rejection (HTTP 500 or uncited solid JSON) must never bypass to raw preset
    const guardPage = await desktopCtx.newPage();
    let staticFallbackRequests = 0;
    await guardPage.route('**/presets/nvda.json', (route) => {
      staticFallbackRequests += 1;
      return route.continue();
    });
    await guardPage.route('**/api/presets/nvda', (route) =>
      route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Preset failed CutawayScene schema validation' }),
      })
    );
    await guardPage.goto(baseUrl, { waitUntil: 'networkidle' });
    await waitForScene(guardPage, presets['firecrawl-repo'].id, presets['firecrawl-repo'].solids.length);
    await guardPage.locator('.preset-btn[data-preset="nvda"]').click();
    await guardPage.locator('#status-banner:not([hidden])').waitFor({ state: 'visible', timeout: 5000 });
    const stateAfter500 = await guardPage.evaluate(() => window.__OPENCUTAWAY_STATE__);
    assert.equal(stateAfter500.sceneId, presets['firecrawl-repo'].id, `${engineName}: HTTP 500 bypassed schema rejection`);
    assert.equal(staticFallbackRequests, 0, `${engineName}: viewer fell back to raw ./presets/nvda.json after API 500`);

    // Also verify client-side integrity guard rejects an uncited solid even on HTTP 200
    await guardPage.unroute('**/api/presets/nvda');
    const corruptedNvda = structuredClone(presets.nvda);
    delete corruptedNvda.receipts['rcpt-nvda-hyperscale'];
    await guardPage.route('**/api/presets/nvda', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(corruptedNvda),
      })
    );
    await guardPage.locator('.preset-btn[data-preset="nvda"]').click();
    await guardPage.locator('#status-banner:not([hidden])').waitFor({ state: 'visible', timeout: 5000 });
    const stateAfterCorrupt = await guardPage.evaluate(() => window.__OPENCUTAWAY_STATE__);
    assert.equal(stateAfterCorrupt.sceneId, presets['firecrawl-repo'].id, `${engineName}: uncited solid rendered despite integrity guard`);

    // Verify malformed solid geometry (e.g. position object instead of tuple) is rejected BEFORE changing title/meshes
    await guardPage.unroute('**/api/presets/nvda');
    const badGeoNvda = structuredClone(presets.nvda);
    badGeoNvda.solids[0].position = { x: 0, y: 0, z: 0 };
    await guardPage.route('**/api/presets/nvda', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(badGeoNvda),
      })
    );
    const guardPageErrors = [];
    guardPage.on('pageerror', (err) => guardPageErrors.push(err instanceof Error ? err.message : String(err)));
    await guardPage.locator('.preset-btn[data-preset="nvda"]').click();
    await guardPage.locator('#status-banner:not([hidden])').waitFor({ state: 'visible', timeout: 5000 });
    const titleAfterBadGeo = (await guardPage.locator('#scene-title').textContent()).trim();
    const stateAfterBadGeo = await guardPage.evaluate(() => window.__OPENCUTAWAY_STATE__);
    assert.equal(titleAfterBadGeo, presets['firecrawl-repo'].title, `${engineName}: malformed geometry mutated scene title`);
    assert.equal(stateAfterBadGeo.sceneId, presets['firecrawl-repo'].id, `${engineName}: malformed geometry mutated active scene`);
    assert.deepEqual(guardPageErrors, [], `${engineName}: malformed geometry threw unhandled pageerror`);

    // Verify pasting a 308-char URL is NOT silently truncated by maxlength and does NOT trigger /api/cutaway
    let cutawayApiCalls = 0;
    await guardPage.route('**/api/cutaway', (route) => {
      cutawayApiCalls += 1;
      return route.abort();
    });
    const longUrl = `https://example.org/${'a'.repeat(280)}/release`;
    assert.equal(longUrl.length, 308);
    await guardPage.locator('#target-input').fill(longUrl);
    const inputVal = await guardPage.locator('#target-input').inputValue();
    assert.equal(inputVal.length, 308, `${engineName}: #target-input silently truncated 308-char URL to ${inputVal.length}`);
    await guardPage.locator('#inspect-btn').click();
    await guardPage.locator('#status-banner:not([hidden])').waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(cutawayApiCalls, 0, `${engineName}: submitting 308-char URL fired /api/cutaway instead of rejecting client-side`);

    await guardPage.close();
    summary.schemaRejectionGuard = 'verified';
    summary.malformedGeometryGuard = 'verified';
    summary.longUrlNoTruncationGuard = 'verified';

    await desktopCtx.close();

    // 6. Mobile 390x844
    const mobileCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      hasTouch: true,
    });
    const mPage = await mobileCtx.newPage();
    const mobileConsoleErrors = [];
    const mobilePageErrors = [];
    mPage.on('console', (msg) => {
      if (msg.type() === 'error') mobileConsoleErrors.push(msg.text());
    });
    mPage.on('pageerror', (err) => {
      mobilePageErrors.push(err instanceof Error ? err.message : String(err));
    });

    await mPage.goto(baseUrl, { waitUntil: 'networkidle' });
    await waitForScene(mPage, presets['firecrawl-repo'].id, presets['firecrawl-repo'].solids.length);

    // Switch to NVDA on mobile for crisp stacked verification + WebKit mobile screenshot
    await mPage.locator('.preset-btn[data-preset="nvda"]').click();
    await waitForScene(mPage, presets.nvda.id, presets.nvda.solids.length);
    await assertSolidReceiptMatches(mPage, presets.nvda, 'nvda-hyperscale-core', 'Verified');

    summary.mobileOverflow = await assertNoHorizontalOverflow(mPage, `${engineName} mobile`);
    summary.canvasStats.mobileNvda = await checkCanvasNonBlank(mPage);

    // Confirm stacked vertical layout on mobile (receipt panel positioned below stage panel)
    const stacked = await mPage.evaluate(() => {
      const stage = document.querySelector('.stage-panel')?.getBoundingClientRect();
      const receipt = document.querySelector('.receipt-panel')?.getBoundingClientRect();
      if (!stage || !receipt) return { ok: false, reason: 'Missing stage or receipt panel' };
      return {
        ok: receipt.top >= stage.bottom - 2 && stage.width <= window.innerWidth && receipt.width <= window.innerWidth,
        stageTop: Math.round(stage.top),
        stageBottom: Math.round(stage.bottom),
        stageWidth: Math.round(stage.width),
        receiptTop: Math.round(receipt.top),
        receiptWidth: Math.round(receipt.width),
      };
    });
    assert.ok(stacked.ok, `${engineName} mobile layout is not cleanly stacked: ${JSON.stringify(stacked)}`);
    summary.mobileStacked = stacked;

    if (engineName === 'webkit') {
      const out = path.join(SCREENSHOT_DIR, 'qa_webkit_nvda_mobile.png');
      await mPage.screenshot({ path: out, fullPage: true });
      summary.screenshots.push(out);
    }

    assert.deepEqual(mobileConsoleErrors, [], `${engineName} mobile console errors: ${mobileConsoleErrors.join(' | ')}`);
    assert.deepEqual(mobilePageErrors, [], `${engineName} mobile page errors: ${mobilePageErrors.join(' | ')}`);
    await mobileCtx.close();
  } finally {
    await browser.close();
  }

  return summary;
}

async function main() {
  const presets = {
    'firecrawl-repo': loadPresetJson('firecrawl-repo'),
    nvda: loadPresetJson('nvda'),
    tp53: loadPresetJson('tp53'),
  };

  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const srv = await startLocalServer(0, '127.0.0.1');

  try {
    const chromiumSummary = await runBrowserSuite('chromium', chromium, srv.url, presets);
    const webkitSummary = await runBrowserSuite('webkit', webkit, srv.url, presets);

    console.log(
      JSON.stringify(
        {
          ok: true,
          serverUrl: srv.url,
          results: [chromiumSummary, webkitSummary],
        },
        null,
        2
      )
    );
  } finally {
    await srv.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
