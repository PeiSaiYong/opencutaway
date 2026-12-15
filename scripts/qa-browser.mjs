import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { startLocalServer } from '../src/server.mjs';
import { compileRepoOrUrlScene } from '../src/grounding.mjs';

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
const SCRATCH_SCREENSHOT_DIR = path.join(SCREENSHOT_DIR, 'scratch');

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

async function assertCalloutsValid(page, label, { minVisible, exactVisible = null, checkDockClearance = true } = {}) {
  const report = await page.evaluate(({ checkDock }) => {
    const frame = document.getElementById('stage-canvas-frame');
    const svg = document.getElementById('callout-svg');
    const dock = document.querySelector('.control-dock');
    const pills = Array.from(document.querySelectorAll('#callout-layer .callout-pill:not([hidden])'));
    const polylines = svg ? Array.from(svg.querySelectorAll('polyline')) : [];
    const circles = svg ? Array.from(svg.querySelectorAll('circle')) : [];

    const frameRect = frame ? frame.getBoundingClientRect() : null;
    const dockRect = dock && checkDock ? dock.getBoundingClientRect() : null;
    const rects = pills.map((el) => {
      const r = el.getBoundingClientRect();
      return {
        id: el.dataset.solidId || '',
        text: (el.textContent || '').trim(),
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
      };
    });

    const overlaps = [];
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i];
        const b = rects[j];
        const xOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const yOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (xOverlap > 0.5 && yOverlap > 0.5) {
          overlaps.push(`${a.id} <-> ${b.id} (${Math.round(xOverlap)}x${Math.round(yOverlap)}px)`);
        }
      }
    }

    const clipped = [];
    const dockCollisions = [];
    const anchorUnderPill = [];
    const anchorOverlaps = [];
    const leaderThroughPill = [];
    const leaderCrossings = [];

    for (const r of rects) {
      if (
        frameRect &&
        (r.left < frameRect.left - 1 ||
          r.right > frameRect.right + 1 ||
          r.top < frameRect.top - 1 ||
          r.bottom > frameRect.bottom + 1)
      ) {
        clipped.push(`${r.id} outside frame`);
      }
      if (dockRect && dockRect.height > 0 && window.innerWidth > 960) {
        const xOv = Math.min(r.right, dockRect.right) - Math.max(r.left, dockRect.left);
        const yOv = Math.min(r.bottom, dockRect.bottom) - Math.max(r.top, dockRect.top);
        if (xOv > 0.5 && yOv > 0.5) {
          dockCollisions.push(`${r.id} overlaps dock (${Math.round(yOv)}px)`);
        }
      }
    }

    // Check zero anchor dots sit underneath any visible callout pill, overlap the dock, or overlap each other
    const anchorCircles = circles
      .filter((c) => c.getAttribute('data-role') === 'anchor')
      .map((circle) => ({
        id: circle.getAttribute('data-solid-id') || '',
        ax: (frameRect?.left || 0) + Number(circle.getAttribute('cx')),
        ay: (frameRect?.top || 0) + Number(circle.getAttribute('cy')),
        r: Number(circle.getAttribute('r')) || 2.6,
      }));
    for (const a of anchorCircles) {
      for (const r of rects) {
        if (a.ax >= r.left - 1 && a.ax <= r.right + 1 && a.ay >= r.top - 1 && a.ay <= r.bottom + 1) {
          anchorUnderPill.push(`${a.id} anchor inside pill ${r.id}`);
        }
      }
      if (dockRect && dockRect.height > 0 && window.innerWidth > 960) {
        if (
          a.ax + a.r >= dockRect.left &&
          a.ax - a.r <= dockRect.right &&
          a.ay + a.r >= dockRect.top &&
          a.ay - a.r <= dockRect.bottom
        ) {
          dockCollisions.push(`${a.id} anchor overlaps dock`);
        }
      }
    }
    for (let i = 0; i < anchorCircles.length; i++) {
      for (let j = i + 1; j < anchorCircles.length; j++) {
        const a = anchorCircles[i];
        const b = anchorCircles[j];
        const dist = Math.hypot(a.ax - b.ax, a.ay - b.ay);
        const minDist = a.r + b.r + 1.5;
        if (dist < minDist) {
          anchorOverlaps.push(`${a.id} <-> ${b.id} (${dist.toFixed(1)}px < ${minDist.toFixed(1)}px)`);
        }
      }
    }

    // Check zero pairwise SVG leader-line crossings and zero leader segments passing through any pill
    const segsOf = (poly) => {
      const pts = (poly.getAttribute('points') || '')
        .trim()
        .split(/\s+/)
        .map((pair) => {
          const [x, y] = pair.split(',').map(Number);
          return { x: (frameRect?.left || 0) + x, y: (frameRect?.top || 0) + y };
        });
      const out = [];
      for (let k = 0; k < pts.length - 1; k++) {
        out.push([pts[k], pts[k + 1]]);
      }
      return out;
    };
    const cross2 = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
    const segsCross = (a, b, c, d) => {
      const eps = 1e-3;
      if (
        Math.max(a.x, b.x) < Math.min(c.x, d.x) - eps ||
        Math.max(c.x, d.x) < Math.min(a.x, b.x) - eps ||
        Math.max(a.y, b.y) < Math.min(c.y, d.y) - eps ||
        Math.max(c.y, d.y) < Math.min(a.y, b.y) - eps
      ) {
        return false;
      }
      const o1 = cross2(a, b, c);
      const o2 = cross2(a, b, d);
      const o3 = cross2(c, d, a);
      const o4 = cross2(c, d, b);
      return ((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) && ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps));
    };
    const segHitsRect = (a, b, r) => {
      const left = r.left + 0.5;
      const right = r.right - 0.5;
      const top = r.top + 0.5;
      const bottom = r.bottom - 0.5;
      if (left >= right || top >= bottom) return false;
      const inside = (p) => p.x >= left && p.x <= right && p.y >= top && p.y <= bottom;
      if (inside(a) || inside(b)) return true;
      const tl = { x: left, y: top };
      const tr = { x: right, y: top };
      const br = { x: right, y: bottom };
      const bl = { x: left, y: bottom };
      return segsCross(a, b, tl, tr) || segsCross(a, b, tr, br) || segsCross(a, b, br, bl) || segsCross(a, b, bl, tl);
    };

    const parsedPolys = polylines.map((poly) => ({
      id: poly.getAttribute('data-solid-id') || '',
      segs: segsOf(poly),
    }));
    for (const poly of parsedPolys) {
      for (const [a, b] of poly.segs) {
        for (const r of rects) {
          if (segHitsRect(a, b, r)) {
            leaderThroughPill.push(`${poly.id} leader through pill ${r.id}`);
          }
        }
      }
    }
    for (let i = 0; i < parsedPolys.length; i++) {
      for (let j = i + 1; j < parsedPolys.length; j++) {
        let hit = false;
        for (const [a, b] of parsedPolys[i].segs) {
          for (const [c, d] of parsedPolys[j].segs) {
            if (segsCross(a, b, c, d)) {
              hit = true;
              break;
            }
          }
          if (hit) break;
        }
        if (hit) {
          leaderCrossings.push(`${parsedPolys[i].id} x ${parsedPolys[j].id}`);
        }
      }
    }

    return {
      pillCount: pills.length,
      polylineCount: polylines.length,
      circleCount: circles.length,
      stateCount: window.__OPENCUTAWAY_STATE__?.visibleCalloutCount ?? -1,
      overlaps,
      clipped,
      dockCollisions,
      anchorUnderPill,
      anchorOverlaps,
      leaderThroughPill,
      leaderCrossings,
      sampleTexts: rects.slice(0, 5).map((r) => r.text),
    };
  }, { checkDock: checkDockClearance });

  if (exactVisible !== null) {
    assert.equal(report.pillCount, exactVisible, `${label}: expected exact ${exactVisible} callout pills, got ${report.pillCount}`);
  } else if (typeof minVisible === 'number') {
    assert.ok(report.pillCount >= minVisible, `${label}: expected >= ${minVisible} callout pills, got ${report.pillCount}`);
  }
  assert.equal(report.polylineCount, report.pillCount, `${label}: SVG leader-line count mismatch (${report.polylineCount} vs ${report.pillCount})`);
  assert.equal(report.circleCount, report.pillCount * 2, `${label}: SVG anchor dot count mismatch`);
  assert.equal(report.stateCount, report.pillCount, `${label}: __OPENCUTAWAY_STATE__.visibleCalloutCount mismatch`);
  assert.deepEqual(report.overlaps, [], `${label}: overlapping callout pills: ${report.overlaps.join(', ')}`);
  assert.deepEqual(report.clipped, [], `${label}: clipped callout pills: ${report.clipped.join(', ')}`);
  assert.deepEqual(report.dockCollisions, [], `${label}: dock collisions: ${report.dockCollisions.join(', ')}`);
  assert.deepEqual(report.anchorUnderPill, [], `${label}: anchors covered by pills: ${report.anchorUnderPill.join(', ')}`);
  assert.deepEqual(report.anchorOverlaps, [], `${label}: overlapping anchor markers: ${report.anchorOverlaps.join(', ')}`);
  assert.deepEqual(report.leaderThroughPill, [], `${label}: leader lines through pills: ${report.leaderThroughPill.join(', ')}`);
  assert.deepEqual(report.leaderCrossings, [], `${label}: crossing leader lines: ${report.leaderCrossings.join(', ')}`);
  return report;
}

async function assertSolidReceiptMatches(page, preset, solidId, expectedTierText, { viaCallout = false } = {}) {
  const solid = preset.solids.find((s) => s.id === solidId);
  assert.ok(solid, `Missing solid ${solidId} in preset ${preset.id}`);
  const receipt = preset.receipts[solid.receiptId];
  assert.ok(receipt, `Missing receipt ${solid.receiptId} for solid ${solidId}`);

  const selector = viaCallout
    ? `#callout-layer button.callout-pill[data-solid-id="${solidId}"]:not([hidden])`
    : `#layer-strip button[data-solid-id="${solidId}"]`;
  const btn = page.locator(selector);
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

async function assertSceneFramingAndZeroOverlaps(page, label, { checkDockClearance = true, checkOverlaps = true } = {}) {
  const report = await page.evaluate(({ checkDock }) => {
    const s = window.__OPENCUTAWAY_STATE__;
    const frame = document.getElementById('stage-canvas-frame')?.getBoundingClientRect();
    const dock = document.querySelector('.control-dock')?.getBoundingClientRect();
    const dockTopLocal =
      checkDock && dock && frame && dock.height > 0 && window.innerWidth > 960
        ? Math.round(dock.top - frame.top)
        : null;
    return {
      explodePct: s?.explodePct,
      cutawayEnabled: s?.cutawayEnabled,
      explodedOverlapCount: s?.explodedOverlapCount ?? -1,
      explodedOverlaps: s?.explodedOverlaps ?? [],
      bounds: s?.sceneViewportBounds ?? null,
      dockTopLocal,
    };
  }, { checkDock: checkDockClearance });

  if (checkOverlaps) {
    assert.equal(
      report.explodedOverlapCount,
      0,
      `${label}: expected 0 active 3D overlaps, got ${report.explodedOverlapCount}: ${JSON.stringify(report.explodedOverlaps)}`
    );
  }
  assert.ok(report.bounds, `${label}: missing sceneViewportBounds`);
  assert.ok(
    report.bounds.minX >= -2 && report.bounds.maxX <= report.bounds.width + 2,
    `${label}: horizontal 3D frustum clip detected (${JSON.stringify(report.bounds)})`
  );
  assert.ok(
    report.bounds.minY >= -2 && report.bounds.maxY <= report.bounds.height + 2,
    `${label}: vertical 3D frustum clip detected (${JSON.stringify(report.bounds)})`
  );
  if (report.dockTopLocal !== null) {
    assert.ok(
      report.bounds.maxY <= report.dockTopLocal + 6,
      `${label}: 3D geometry clipped behind control dock (maxY=${report.bounds.maxY} > dockTop=${report.dockTopLocal})`
    );
  }
  return report;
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
    assert.equal(initialState.explodePct, 100, `${engineName}: expected default explodePct === 100 ("Apart"), got ${initialState.explodePct}`);
    summary.rendererMode = initialState.rendererMode;

    const heroHookText = (await page.locator('#hero-hook').textContent())?.trim() || '';
    assert.ok(
      heroHookText.includes('Paste any link to X-ray how it works in 3D'),
      `${engineName}: missing 1-sentence hero hook text (got "${heroHookText}")`
    );

    summary.desktopOverflow = await assertNoHorizontalOverflow(page, `${engineName} desktop`);
    summary.canvasStats.repo = await checkCanvasNonBlank(page);
    summary.framing = {};
    summary.framing.repo = await assertSceneFramingAndZeroOverlaps(page, `${engineName} desktop repo 100%`);
    summary.callouts = {};
    summary.callouts.repo = await assertCalloutsValid(page, `${engineName} desktop repo`, { minVisible: 7 });

    const initialTitle = await page.locator('#scene-title').textContent();
    assert.equal(initialTitle.trim(), presets['firecrawl-repo'].title);

    // Click a 3D callout pill directly on the viewport to verify selection + receipt sync
    await assertSolidReceiptMatches(page, presets['firecrawl-repo'], 'fc-interact-core', 'Verified', { viaCallout: true });

    // Regression #3: clicking directly on SVG anchor coordinates must select THAT exact solid (not a neighbor)
    for (const anchorSolidId of ['fc-mcp-ring', 'fc-v2-bus']) {
      const anchorPt = await page.evaluate((id) => {
        const frame = document.getElementById('stage-canvas-frame')?.getBoundingClientRect();
        const dot = document.querySelector(`#callout-svg circle[data-role="anchor"][data-solid-id="${id}"]`);
        if (!frame || !dot) return null;
        return {
          x: frame.left + Number(dot.getAttribute('cx')),
          y: frame.top + Number(dot.getAttribute('cy')),
        };
      }, anchorSolidId);
      assert.ok(anchorPt, `${engineName}: missing anchor dot for ${anchorSolidId}`);
      await page.mouse.click(anchorPt.x, anchorPt.y);
      const pickedId = await page.evaluate(() => window.__OPENCUTAWAY_STATE__.selectedSolidId);
      assert.equal(pickedId, anchorSolidId, `${engineName}: clicking anchor of ${anchorSolidId} selected ${pickedId}`);
    }
    // Restore fc-interact-core selection for consistent desktop screenshot
    await assertSolidReceiptMatches(page, presets['firecrawl-repo'], 'fc-interact-core', 'Verified', { viaCallout: true });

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

    // 3. Explode slider drag: verify holdView camera freeze during drag + 0 -> 85 spread delta > 1.0
    const sliderBox = await page.locator('#explode-slider').boundingBox();
    assert.ok(sliderBox && sliderBox.width > 20, `${engineName}: missing slider boundingBox for holdView test`);
    const distBeforeHold = await page.evaluate(() => window.__OPENCUTAWAY_STATE__.orbitDistance);
    const holdY = sliderBox.y + sliderBox.height * 0.5;
    await page.mouse.move(sliderBox.x + sliderBox.width * 0.9, holdY);
    await page.mouse.down();
    await page.mouse.move(sliderBox.x + sliderBox.width * 0.25, holdY, { steps: 6 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const midDragState = await page.evaluate(() => ({
      holdView: window.__OPENCUTAWAY_STATE__.holdView,
      orbitDistance: window.__OPENCUTAWAY_STATE__.orbitDistance,
    }));
    assert.equal(midDragState.holdView, true, `${engineName}: expected holdView=true while dragging explode slider`);
    assert.equal(
      midDragState.orbitDistance,
      distBeforeHold,
      `${engineName}: camera orbitDistance jumped during slider drag (${distBeforeHold} -> ${midDragState.orbitDistance})`
    );
    await page.mouse.up();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const postDragHold = await page.evaluate(() => window.__OPENCUTAWAY_STATE__.holdView);
    assert.equal(postDragHold, false, `${engineName}: expected holdView=false after slider pointerup`);

    // 3b. Regression (Astra Check #2 S1-2): 0% -> 100% slider drag without releasing (Cutaway OFF) must expand camera monotonically so 3D never clips behind dock
    await page.locator('#cutaway-toggle').click();
    await dragExplodeSlider(page, 0);
    const dragUpBox = await page.locator('#explode-slider').boundingBox();
    const dragUpY = dragUpBox.y + dragUpBox.height * 0.5;
    await page.mouse.move(dragUpBox.x + 8, dragUpY);
    await page.mouse.down();
    await page.mouse.move(dragUpBox.x + dragUpBox.width - 6, dragUpY, { steps: 10 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await assertSceneFramingAndZeroOverlaps(page, `${engineName} desktop repo mid-drag 0->100 cutaway-off`, { checkOverlaps: false });
    await page.mouse.up();
    await page.locator('#cutaway-toggle').click();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    const stateAt0 = await dragExplodeSlider(page, 0);
    assert.ok(stateAt0.explodePct <= 5, `${engineName}: expected explodePct near 0, got ${stateAt0.explodePct}`);
    const spread0 = computePositionSpread(stateAt0.solidWorldPositions);
    if (engineName === 'chromium') {
      const out0 = path.join(SCRATCH_SCREENSHOT_DIR, 'firecrawl-repo_explode_0.png');
      await page.screenshot({ path: out0, fullPage: false });
      summary.screenshots.push(out0);
    }

    const stateAt85 = await dragExplodeSlider(page, 85);
    assert.ok(stateAt85.explodePct >= 75, `${engineName}: expected explodePct near 85, got ${stateAt85.explodePct}`);
    const spread85 = computePositionSpread(stateAt85.solidWorldPositions);

    const spreadDelta = Number((spread85 - spread0).toFixed(4));
    assert.ok(
      spreadDelta > 1.0,
      `${engineName}: expected explode spread delta > 1.0, got ${spreadDelta} (spread0=${spread0}, spread85=${spread85})`
    );
    summary.explodeSpreadDelta = spreadDelta;

    // Reset slider to 100 ("Apart") for subsequent clean visual shots and zero-overlap checks
    await dragExplodeSlider(page, 100);
    await page.locator('#reset-view-btn').click();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    // 4. Cutaway toggle: ON -> OFF -> ON (and verify 0 overlaps in Cutaway OFF too!)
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
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const snapOff = await getCutawaySnapshot();
    assert.equal(snapOff.ariaPressed, 'false');
    assert.equal(snapOff.label, 'OFF');
    assert.equal(snapOff.stateEnabled, false);
    await assertSceneFramingAndZeroOverlaps(page, `${engineName} desktop repo 100% cutaway-off`);

    await cutawayBtn.click();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const snapOn2 = await getCutawaySnapshot();
    assert.equal(snapOn2.ariaPressed, 'true');
    assert.equal(snapOn2.label, 'ON');
    assert.equal(snapOn2.stateEnabled, true);

    summary.cutawaySequence = [snapOn1.stateEnabled, snapOff.stateEnabled, snapOn2.stateEnabled];

    // 4b. Labels toggle: ON -> OFF -> ON (Regression #1: SVG polylines & display MUST actually disappear when OFF)
    const labelsBtn = page.locator('#labels-toggle');
    assert.equal(await labelsBtn.getAttribute('aria-pressed'), 'true');
    await labelsBtn.click();
    assert.equal(await labelsBtn.getAttribute('aria-pressed'), 'false');
    const offDom = await page.evaluate(() => {
      const svg = document.getElementById('callout-svg');
      return {
        stateCount: window.__OPENCUTAWAY_STATE__.visibleCalloutCount,
        polylines: svg ? svg.querySelectorAll('polyline').length : -1,
        svgHasHidden: svg ? svg.hasAttribute('hidden') : false,
        svgDisplay: svg ? getComputedStyle(svg).display : '',
      };
    });
    assert.equal(offDom.stateCount, 0);
    assert.equal(offDom.polylines, 0, `${engineName}: stale SVG polylines remained visible with Labels OFF`);
    assert.equal(offDom.svgHasHidden, true, `${engineName}: #callout-svg missing hidden attribute when Labels OFF`);
    assert.equal(offDom.svgDisplay, 'none', `${engineName}: #callout-svg display is not none when Labels OFF`);
    await labelsBtn.click();
    assert.equal(await labelsBtn.getAttribute('aria-pressed'), 'true');
    assert.ok((await page.evaluate(() => window.__OPENCUTAWAY_STATE__.visibleCalloutCount)) >= 7);

    // 4c. Regression #2: orbiting downward 150px must still have 0 crossing leader lines
    const canvasBox = await page.locator('#cutaway-canvas').boundingBox();
    assert.ok(canvasBox, 'Canvas bounding box missing for orbit check');
    const orbitCx = canvasBox.x + canvasBox.width * 0.5;
    const orbitCy = canvasBox.y + canvasBox.height * 0.5;
    await page.mouse.move(orbitCx, orbitCy);
    await page.mouse.down();
    await page.mouse.move(orbitCx, orbitCy + 150, { steps: 10 });
    await page.mouse.up();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await assertCalloutsValid(page, `${engineName} desktop repo orbited`, { minVisible: 6 });

    // 4d. Regression #6: from default view, zooming in with 10 upward wheel events must cull offscreen solids instead of pinning at y=12
    await page.locator('#reset-view-btn').click();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const countBeforeZoom = await page.evaluate(() => window.__OPENCUTAWAY_STATE__.visibleCalloutCount);
    await page.mouse.move(orbitCx, orbitCy);
    for (let z = 0; z < 10; z++) {
      await page.mouse.wheel(0, -180);
    }
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const zoomReport = await page.evaluate(() => {
      const anchors = Array.from(document.querySelectorAll('#callout-svg circle[data-role="anchor"]'));
      const pinnedTop = anchors.filter((c) => Number(c.getAttribute('cy')) <= 15).map((c) => c.getAttribute('data-solid-id'));
      return {
        visibleCount: window.__OPENCUTAWAY_STATE__.visibleCalloutCount,
        pinnedTop,
      };
    });
    assert.ok(
      zoomReport.visibleCount < countBeforeZoom,
      `${engineName}: zooming in did not cull offscreen callouts (${zoomReport.visibleCount} vs ${countBeforeZoom})`
    );
    assert.deepEqual(zoomReport.pinnedTop, [], `${engineName}: offscreen anchors pinned near top edge: ${zoomReport.pinnedTop.join(', ')}`);
    await page.locator('#reset-view-btn').click();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    // 4e. Regression #5: at 961x900 narrow desktop, clicking 90% along Explode slider must NOT toggle Cutaway off
    await page.setViewportSize({ width: 961, height: 900 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const narrowSliderBox = await page.locator('#explode-slider').boundingBox();
    assert.ok(narrowSliderBox && narrowSliderBox.width > 40, `${engineName}: narrow desktop slider box missing`);
    await page.mouse.click(narrowSliderBox.x + narrowSliderBox.width * 0.9, narrowSliderBox.y + narrowSliderBox.height * 0.5);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const narrowState = await page.evaluate(() => ({
      explodePct: window.__OPENCUTAWAY_STATE__.explodePct,
      cutawayEnabled: window.__OPENCUTAWAY_STATE__.cutawayEnabled,
    }));
    assert.ok(narrowState.explodePct >= 82, `${engineName}: 961x900 slider 90% click stuck at ${narrowState.explodePct}`);
    assert.equal(narrowState.cutawayEnabled, true, `${engineName}: 961x900 slider click accidentally toggled Cutaway OFF`);

    // 4f. Regression (Astra Check #2 S1-3): at 961x700 Firecrawl (100%), zero anchors may sit behind control dock
    await dragExplodeSlider(page, 100);
    await page.setViewportSize({ width: 961, height: 700 });
    await page.locator('#reset-view-btn').click();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await assertCalloutsValid(page, `${engineName} desktop repo 961x700`, { minVisible: 4 });
    const lowestAnchor = await page.evaluate(() => {
      const frame = document.getElementById('stage-canvas-frame')?.getBoundingClientRect();
      const dots = Array.from(document.querySelectorAll('#callout-svg circle[data-role="anchor"]'));
      if (!frame || dots.length === 0) return null;
      let best = null;
      for (const dot of dots) {
        const y = frame.top + Number(dot.getAttribute('cy'));
        if (!best || y > best.y) {
          best = {
            id: dot.getAttribute('data-solid-id') || '',
            x: frame.left + Number(dot.getAttribute('cx')),
            y,
          };
        }
      }
      return best;
    });
    assert.ok(lowestAnchor, `${engineName}: missing anchor at 961x700`);
    await page.mouse.click(lowestAnchor.x, lowestAnchor.y);
    const after961Click = await page.evaluate(() => ({
      selectedSolidId: window.__OPENCUTAWAY_STATE__.selectedSolidId,
      explodePct: window.__OPENCUTAWAY_STATE__.explodePct,
    }));
    assert.equal(after961Click.selectedSolidId, lowestAnchor.id, `${engineName}: 961x700 lowest anchor click hit ${after961Click.selectedSolidId} instead of ${lowestAnchor.id}`);
    assert.equal(after961Click.explodePct, 100, `${engineName}: 961x700 lowest anchor click intercepted by Explode slider (${after961Click.explodePct}%)`);

    // 4f-2. Regression (Astra Check #1 S1-1): at 1045x800, set Explode to 0% and click 6px inside slider right edge -> Cutaway stays ON & Explode updates
    await page.setViewportSize({ width: 1045, height: 800 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await dragExplodeSlider(page, 0);
    const box1045 = await page.locator('#explode-slider').boundingBox();
    assert.ok(box1045 && box1045.width > 40, `${engineName}: 1045x800 slider box missing`);
    await page.mouse.click(box1045.x + box1045.width - 6, box1045.y + box1045.height * 0.5);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const state1045 = await page.evaluate(() => ({
      explodePct: window.__OPENCUTAWAY_STATE__.explodePct,
      cutawayEnabled: window.__OPENCUTAWAY_STATE__.cutawayEnabled,
    }));
    assert.equal(state1045.cutawayEnabled, true, `${engineName}: 1045x800 slider right-edge click accidentally toggled Cutaway OFF`);
    assert.ok(state1045.explodePct >= 80, `${engineName}: 1045x800 slider right-edge click stuck at ${state1045.explodePct}%`);

    await page.setViewportSize({ width: 1440, height: 900 });
    await dragExplodeSlider(page, 100);
    await page.locator('#reset-view-btn').click();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    // 2 & 5. Switch to NVDA FY26 preset, verify title, solid count, canvas, framing/0 overlaps, all 7 callouts, and click Hyperscale callout
    await page.locator('.preset-btn[data-preset="nvda"]').click();
    await waitForScene(page, presets.nvda.id, presets.nvda.solids.length);
    assert.equal((await page.locator('#scene-title').textContent()).trim(), presets.nvda.title);
    summary.canvasStats.nvda = await checkCanvasNonBlank(page);
    summary.framing.nvda = await assertSceneFramingAndZeroOverlaps(page, `${engineName} desktop nvda 100%`);
    summary.callouts.nvda = await assertCalloutsValid(page, `${engineName} desktop nvda`, { exactVisible: 7 });
    await assertSolidReceiptMatches(page, presets.nvda, 'nvda-hyperscale-core', 'Verified', { viaCallout: true });

    if (engineName === 'chromium') {
      const out = path.join(SCREENSHOT_DIR, 'qa_chromium_nvda_desktop.png');
      await page.screenshot({ path: out, fullPage: false });
      summary.screenshots.push(out);

      // Capture flush 0% ("Together") diagnostic shot then restore to 100%
      await dragExplodeSlider(page, 0);
      const out0 = path.join(SCRATCH_SCREENSHOT_DIR, 'nvda_explode_0.png');
      await page.screenshot({ path: out0, fullPage: false });
      summary.screenshots.push(out0);
      await dragExplodeSlider(page, 100);
      await page.locator('#reset-view-btn').click();
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    }

    // Switch to TP53 Cell preset, verify title, solid count, canvas, framing/0 overlaps, all 8 callouts, click Mitochondrion & Isoform callouts
    await page.locator('.preset-btn[data-preset="tp53"]').click();
    await waitForScene(page, presets.tp53.id, presets.tp53.solids.length);
    assert.equal((await page.locator('#scene-title').textContent()).trim(), presets.tp53.title);
    summary.canvasStats.tp53 = await checkCanvasNonBlank(page);
    summary.framing.tp53 = await assertSceneFramingAndZeroOverlaps(page, `${engineName} desktop tp53 100%`);
    summary.callouts.tp53 = await assertCalloutsValid(page, `${engineName} desktop tp53`, { exactVisible: 8 });

    await assertSolidReceiptMatches(page, presets.tp53, 'tp53-mitochondrion', 'Experimental', { viaCallout: true });
    await assertSolidReceiptMatches(page, presets.tp53, 'tp53-isoform-ring', 'No Evidence Tag - Unverified', { viaCallout: true });

    if (engineName === 'chromium') {
      const out = path.join(SCREENSHOT_DIR, 'qa_chromium_tp53_desktop.png');
      await page.screenshot({ path: out, fullPage: false });
      summary.screenshots.push(out);

      // Capture flush 0% ("Together") diagnostic shot then restore to 100%
      await dragExplodeSlider(page, 0);
      const out0 = path.join(SCRATCH_SCREENSHOT_DIR, 'tp53_explode_0.png');
      await page.screenshot({ path: out0, fullPage: false });
      summary.screenshots.push(out0);
      await dragExplodeSlider(page, 100);
      await page.locator('#reset-view-btn').click();
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    }

    // 5a. Regression (Astra Check #2 S1-2): TP53 with Cutaway Plane OFF - 0 overlaps + clicking every visible anchor selects that exact solid
    await page.locator('#cutaway-toggle').click();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await assertSceneFramingAndZeroOverlaps(page, `${engineName} desktop tp53 100% cutaway-off`);
    await assertCalloutsValid(page, `${engineName} desktop tp53 cutaway-off`, { minVisible: 6 });
    const tp53OffAnchors = await page.evaluate(() => {
      const frame = document.getElementById('stage-canvas-frame')?.getBoundingClientRect();
      if (!frame) return [];
      return Array.from(document.querySelectorAll('#callout-svg circle[data-role="anchor"]')).map((dot) => ({
        id: dot.getAttribute('data-solid-id') || '',
        x: frame.left + Number(dot.getAttribute('cx')),
        y: frame.top + Number(dot.getAttribute('cy')),
      }));
    });
    assert.ok(
      tp53OffAnchors.some((a) => a.id === 'tp53-nuclear-envelope'),
      `${engineName}: expected tp53-nuclear-envelope anchor visible with Cutaway Plane OFF`
    );
    for (const anchor of tp53OffAnchors) {
      await page.mouse.click(anchor.x, anchor.y);
      const pickedId = await page.evaluate(() => window.__OPENCUTAWAY_STATE__.selectedSolidId);
      assert.equal(pickedId, anchor.id, `${engineName}: TP53 Cutaway OFF anchor click for ${anchor.id} selected ${pickedId}`);
    }
    await page.locator('#cutaway-toggle').click();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    // 5a-2. Regression (Astra Check #2 S1-1): at 961x900 TP53, drag right 110px + 6 upward wheel (-180) must have 0 leaderThroughPill
    await page.setViewportSize({ width: 961, height: 900 });
    await page.locator('#reset-view-btn').click();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const tp53Box = await page.locator('#cutaway-canvas').boundingBox();
    assert.ok(tp53Box, `${engineName}: missing canvas box for TP53 961x900 check`);
    const tpCx = tp53Box.x + tp53Box.width * 0.5;
    const tpCy = tp53Box.y + tp53Box.height * 0.5;
    await page.mouse.move(tpCx, tpCy);
    await page.mouse.down();
    await page.mouse.move(tpCx + 110, tpCy, { steps: 10 });
    await page.mouse.up();
    await page.mouse.move(tpCx, tpCy);
    for (let z = 0; z < 6; z++) {
      await page.mouse.wheel(0, -180);
    }
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await assertCalloutsValid(page, `${engineName} desktop tp53 961x900 zoomed-orbited`, { minVisible: 1 });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('#reset-view-btn').click();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    // 5a-2b. Regression (Astra Check #1 S1-3): at 1920x800 TP53 100% Apart Cutaway OFF, reset + drag 125px left and 130px down without zooming must NOT clip behind dock
    await page.setViewportSize({ width: 1920, height: 800 });
    await page.locator('#cutaway-toggle').click();
    await page.locator('#reset-view-btn').click();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const wideBox = await page.locator('#cutaway-canvas').boundingBox();
    assert.ok(wideBox, `${engineName}: missing canvas box for TP53 1920x800 orbit check`);
    const wCx = wideBox.x + wideBox.width * 0.5;
    const wCy = wideBox.y + wideBox.height * 0.5;
    await page.mouse.move(wCx, wCy);
    await page.mouse.down();
    await page.mouse.move(wCx - 125, wCy + 130, { steps: 10 });
    await page.mouse.up();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await assertSceneFramingAndZeroOverlaps(page, `${engineName} desktop tp53 1920x800 cutaway-off orbited`);
    await page.locator('#cutaway-toggle').click();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('#reset-view-btn').click();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    // 5a-3. Dynamic compiled URL scene via POST /api/cutaway (real compileRepoOrUrlScene on README.md)
    if (engineName === 'chromium') {
      const dynamicReadme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
      const compiledScene = compileRepoOrUrlScene({
        url: 'https://github.com/PeiSaiYong/opencutaway',
        markdown: dynamicReadme,
        observedAt: '2026-12-15T00:00:00Z',
      });
      await page.route('**/api/cutaway', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(compiledScene),
        })
      );
      await page.locator('#target-input').fill('https://github.com/PeiSaiYong/opencutaway');
      await page.locator('#inspect-btn').click();
      await waitForScene(page, compiledScene.id, compiledScene.solids.length);
      summary.framing.dynamicUrl = await assertSceneFramingAndZeroOverlaps(page, `${engineName} desktop dynamic-url 100%`);
      summary.callouts.dynamicUrl = await assertCalloutsValid(page, `${engineName} desktop dynamic-url 100%`, { minVisible: 5 });
      const outDyn = path.join(SCRATCH_SCREENSHOT_DIR, 'dynamic_url_100.png');
      await page.screenshot({ path: outDyn, fullPage: false });
      summary.screenshots.push(outDyn);
      await page.unroute('**/api/cutaway');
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
    summary.callouts.mobileNvda = await assertCalloutsValid(mPage, `${engineName} mobile nvda`, { minVisible: 3, checkDockClearance: false });

    summary.mobileOverflow = await assertNoHorizontalOverflow(mPage, `${engineName} mobile`);
    summary.canvasStats.mobileNvda = await checkCanvasNonBlank(mPage);

    // Regression #4: verify TP53 on mobile 390x844 (both Cutaway ON and OFF) keeps 3D geometry clear of callout rails and has zero crossings
    await mPage.locator('.preset-btn[data-preset="tp53"]').click();
    await waitForScene(mPage, presets.tp53.id, presets.tp53.solids.length);
    summary.callouts.mobileTp53 = await assertCalloutsValid(mPage, `${engineName} mobile tp53`, { minVisible: 3, checkDockClearance: false });
    await mPage.locator('#cutaway-toggle').click();
    await mPage.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const mobileTp53OffFraming = await assertSceneFramingAndZeroOverlaps(mPage, `${engineName} mobile tp53 cutaway-off`, { checkDockClearance: false });
    assert.ok(
      mobileTp53OffFraming.bounds.minX >= 122 && mobileTp53OffFraming.bounds.maxX <= 268,
      `${engineName} mobile tp53 cutaway-off 3D mesh encroached on callout rails: ${JSON.stringify(mobileTp53OffFraming.bounds)}`
    );
    await assertCalloutsValid(mPage, `${engineName} mobile tp53 cutaway-off`, { minVisible: 3, checkDockClearance: false });
    await mPage.locator('#cutaway-toggle').click();
    await mPage.locator('.preset-btn[data-preset="nvda"]').click();
    await waitForScene(mPage, presets.nvda.id, presets.nvda.solids.length);
    await assertSolidReceiptMatches(mPage, presets.nvda, 'nvda-hyperscale-core', 'Verified');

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
  fs.mkdirSync(SCRATCH_SCREENSHOT_DIR, { recursive: true });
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
