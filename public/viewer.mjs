import * as THREE from './vendor/three-0.187.0.min.js';
import {
  buildSolidGeometry as createSolidGeometry,
  computeExplodePlan,
  cutInTwo,
  measureActiveOverlaps,
} from './explode-solver.mjs';

const DEFAULT_PRESET_ID = 'firecrawl-repo';
const DEFAULT_EXPLODE_PCT = 100;
const SELECT_HEX = 0xf97316;
const UNVERIFIED_HEX = 0xf59e0b;
const AXIS_HEX = 0x38bdf8;
const MAX_TARGET_LENGTH = 300;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const SCENE_MODES = new Set(['repo', 'url', 'ticker', 'protein']);
const SOLID_KINDS = new Set(['box', 'cyl', 'ball', 'ring', 'tube']);
const SOLID_ROLES = new Set(['shell', 'core', 'layer', 'connector']);
const EVIDENCE_TIERS = new Set(['verified', 'experimental', 'unverified']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const GITHUB_SHORTHAND_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?\/[A-Za-z0-9._-]+$/;
const SCHEMELESS_DOMAIN_RE = /^(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}(?::\d+)?(?:[/?#].*)?$/;
const ISO_TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|([+-])(\d{2}):(\d{2}))$/;

const PRESET_SCENE_ID_MAP = {
  'firecrawl-repo': 'firecrawl-repo',
  'nvda-fy2026': 'nvda',
  'nvda': 'nvda',
  'tp53-human': 'tp53',
  'tp53': 'tp53',
};

// DOM references
const dom = {
  targetForm: document.getElementById('target-form'),
  targetInput: document.getElementById('target-input'),
  inspectBtn: document.getElementById('inspect-btn'),
  presetButtons: Array.from(document.querySelectorAll('.preset-btn')),
  verificationStatus: document.getElementById('verification-status'),
  verificationStatusText: document.getElementById('verification-status-text'),
  statusBanner: document.getElementById('status-banner'),
  sceneTitle: document.getElementById('scene-title'),
  sceneSubtitle: document.getElementById('scene-subtitle'),
  stageTelemetry: document.getElementById('stage-telemetry'),
  layerStrip: document.getElementById('layer-strip'),
  viewportWrap: document.getElementById('viewport-wrap'),
  stageCanvasFrame: document.getElementById('stage-canvas-frame'),
  cutawayCanvas: document.getElementById('cutaway-canvas'),
  fallbackCanvas: document.getElementById('fallback-canvas'),
  calloutSvg: document.getElementById('callout-svg'),
  calloutLayer: document.getElementById('callout-layer'),
  controlDock: document.querySelector('.control-dock'),
  explodeSlider: document.getElementById('explode-slider'),
  explodeReadout: document.getElementById('explode-readout'),
  cutawayToggle: document.getElementById('cutaway-toggle'),
  cutawayStateText: document.getElementById('cutaway-state-text'),
  labelsToggle: document.getElementById('labels-toggle'),
  labelsStateText: document.getElementById('labels-state-text'),
  resetViewBtn: document.getElementById('reset-view-btn'),
  receiptCredits: document.getElementById('receipt-credits'),
  receiptSolidSwatch: document.getElementById('receipt-solid-swatch'),
  receiptSolidLabel: document.getElementById('receipt-solid-label'),
  receiptSolidMeta: document.getElementById('receipt-solid-meta'),
  receiptTier: document.getElementById('receipt-tier'),
  receiptTierText: document.getElementById('receipt-tier-text'),
  receiptTitle: document.getElementById('receipt-title'),
  receiptSourceMeta: document.getElementById('receipt-source-meta'),
  receiptPath: document.getElementById('receipt-path'),
  receiptQuote: document.getElementById('receipt-quote'),
  receiptMetricsSection: document.getElementById('receipt-metrics-section'),
  receiptMetrics: document.getElementById('receipt-metrics'),
  receiptObserved: document.getElementById('receipt-observed'),
  receiptLink: document.getElementById('receipt-link'),
  firecrawlKeyInput: document.getElementById('firecrawl-key-input'),
  clearKeyBtn: document.getElementById('clear-key-btn'),
  keyStatus: document.getElementById('key-status'),
};

// Strictly in-memory optional user API key (never persisted to browser storage)
let sessionFirecrawlKey = '';

const state = {
  scene: null,
  activePreset: DEFAULT_PRESET_ID,
  selectedSolidId: null,
  explodePct: DEFAULT_EXPLODE_PCT,
  cutawayEnabled: true,
  labelsEnabled: true,
  rendererMode: 'webgl',
  isSubmitting: false,
  holdView: false,
  userZoomed: false,
  orbit: {
    azimuth: THREE.MathUtils.degToRad(38),
    elevation: THREE.MathUtils.degToRad(26),
    distance: 13.5,
    target: new THREE.Vector3(0, 0, 0),
  },
};

// Active 3D / 2.5D runtime state
let renderer = null;
let threeScene = null;
let camera = null;
let modelRoot = null;
let helperRoot = null;
let floorGrid = null;
let explodeAxisLine = null;
let cutawayPlaneHelper = null;
let clipPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0.15);
let activeCanvas = dom.cutawayCanvas;
let ctx2d = null;
let solidEntries = [];
let layerButtonsById = new Map();
let calloutButtonsById = new Map();
let pillMetricsById = new Map();
let cachedPillMaxWidth = 0;
let lastCalloutSideById = new Map();
let visibleCalloutIds = [];
let rafPending = false;
let loadRequestToken = 0;
let activeSubmitController = null;
let layerStripObserver = null;

const SVG_NS = 'http://www.w3.org/2000/svg';
const _projVec = new THREE.Vector3();
const _camRight = new THREE.Vector3();

const raycaster = new THREE.Raycaster();
const pointerNdc = new THREE.Vector2();

function isSafeHttpsUrl(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('https://')) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function isValidHexColor(raw) {
  return typeof raw === 'string' && HEX_COLOR_RE.test(raw);
}

function isValidIsoTimestamp(raw) {
  if (typeof raw !== 'string') return false;
  const match = ISO_TIMESTAMP_RE.exec(raw);
  if (!match) return false;
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;
  if (match[7]) {
    const offHour = Number(match[8]);
    const offMin = Number(match[9]);
    if (offHour > 23 || offMin > 59) return false;
  }
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return false;
  // Reject non-existent calendar dates like Feb 30 that Date.parse rolls over
  const year = Number(match[1]);
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

function isFiniteTuple3(val, min = -Infinity, max = Infinity) {
  if (!Array.isArray(val) || val.length !== 3) return false;
  for (let i = 0; i < 3; i++) {
    const n = val[i];
    if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) {
      return false;
    }
  }
  return true;
}

function getNormalizedTargetCandidate(rawTarget) {
  if (/^https?:\/\//i.test(rawTarget)) {
    return rawTarget;
  }
  if (/^repo:/i.test(rawTarget)) {
    const rest = rawTarget.slice(5).trim();
    if (/^https?:\/\//i.test(rest)) return rest;
    if (GITHUB_SHORTHAND_RE.test(rest)) return `https://github.com/${rest}`;
    return rest;
  }
  if (GITHUB_SHORTHAND_RE.test(rawTarget)) {
    return `https://github.com/${rawTarget}`;
  }
  if (SCHEMELESS_DOMAIN_RE.test(rawTarget)) {
    return `https://${rawTarget}`;
  }
  return rawTarget;
}

function validateSceneIntegrity(scene) {
  if (!scene || typeof scene !== 'object' || Array.isArray(scene)) {
    return { ok: false, error: 'Scene payload must be an object.' };
  }
  if (scene.schemaVersion !== '1.0') {
    return { ok: false, error: 'Unsupported or missing CutawayScene schemaVersion.' };
  }
  if (!SCENE_MODES.has(scene.mode)) {
    return { ok: false, error: 'Scene mode must be repo, url, ticker, or protein.' };
  }
  if (scene.explodeAxis !== undefined && !isFiniteTuple3(scene.explodeAxis)) {
    return { ok: false, error: 'Scene explodeAxis must be a finite 3-tuple.' };
  }
  if (scene.cutawayPlane !== undefined) {
    if (
      !scene.cutawayPlane ||
      typeof scene.cutawayPlane !== 'object' ||
      !isFiniteTuple3(scene.cutawayPlane.normal) ||
      typeof scene.cutawayPlane.constant !== 'number' ||
      !Number.isFinite(scene.cutawayPlane.constant)
    ) {
      return { ok: false, error: 'Scene cutawayPlane is invalid.' };
    }
  }
  if (scene.camera !== undefined) {
    if (
      !scene.camera ||
      typeof scene.camera !== 'object' ||
      typeof scene.camera.distance !== 'number' || !Number.isFinite(scene.camera.distance) ||
      typeof scene.camera.azimuthDeg !== 'number' || !Number.isFinite(scene.camera.azimuthDeg) ||
      typeof scene.camera.elevationDeg !== 'number' || !Number.isFinite(scene.camera.elevationDeg)
    ) {
      return { ok: false, error: 'Scene camera settings are invalid.' };
    }
  }
  if (!Array.isArray(scene.groups) || scene.groups.length === 0 || scene.groups.length > 16) {
    return { ok: false, error: 'Scene must define between 1 and 16 groups.' };
  }
  const groupIds = new Set();
  for (const group of scene.groups) {
    if (
      !group ||
      typeof group !== 'object' ||
      Array.isArray(group) ||
      typeof group.id !== 'string' ||
      group.id.trim().length === 0 ||
      FORBIDDEN_KEYS.has(group.id)
    ) {
      return { ok: false, error: 'Scene contains a group with an invalid or forbidden id.' };
    }
    if (groupIds.has(group.id)) {
      return { ok: false, error: `Duplicate group id "${group.id}".` };
    }
    if (!isFiniteTuple3(group.explodeOffset)) {
      return { ok: false, error: `Group "${group.id}" explodeOffset must be a finite 3-tuple.` };
    }
    groupIds.add(group.id);
  }
  if (!Array.isArray(scene.solids) || scene.solids.length === 0 || scene.solids.length > 64) {
    return { ok: false, error: 'Scene must define between 1 and 64 solids.' };
  }
  if (!scene.receipts || typeof scene.receipts !== 'object' || Array.isArray(scene.receipts)) {
    return { ok: false, error: 'Scene receipts map is missing or invalid.' };
  }
  for (const receiptKey of Object.getOwnPropertyNames(scene.receipts)) {
    if (FORBIDDEN_KEYS.has(receiptKey)) {
      return { ok: false, error: `Receipt map contains forbidden key "${receiptKey}".` };
    }
  }

  const solidIds = new Set();
  for (const solid of scene.solids) {
    if (
      !solid ||
      typeof solid !== 'object' ||
      Array.isArray(solid) ||
      typeof solid.id !== 'string' ||
      solid.id.trim().length === 0 ||
      FORBIDDEN_KEYS.has(solid.id)
    ) {
      return { ok: false, error: 'Scene contains a solid with an invalid or forbidden id.' };
    }
    if (solidIds.has(solid.id)) {
      return { ok: false, error: `Duplicate solid id "${solid.id}".` };
    }
    solidIds.add(solid.id);

    if (typeof solid.groupId !== 'string' || !groupIds.has(solid.groupId)) {
      return { ok: false, error: `Solid "${solid.id}" references unknown group "${solid.groupId}".` };
    }
    if (!SOLID_KINDS.has(solid.kind)) {
      return { ok: false, error: `Solid "${solid.id}" has invalid geometry kind.` };
    }
    if (!SOLID_ROLES.has(solid.role)) {
      return { ok: false, error: `Solid "${solid.id}" has invalid role.` };
    }
    if (!EVIDENCE_TIERS.has(solid.evidenceTier)) {
      return { ok: false, error: `Solid "${solid.id}" has invalid evidenceTier.` };
    }
    if (!isFiniteTuple3(solid.position, -25, 25)) {
      return { ok: false, error: `Solid "${solid.id}" position must be a finite 3-tuple in [-25, 25].` };
    }
    if (!isFiniteTuple3(solid.size, 0.08, 20)) {
      return { ok: false, error: `Solid "${solid.id}" size must be a finite 3-tuple in [0.08, 20].` };
    }
    if (solid.rotationDeg !== undefined && !isFiniteTuple3(solid.rotationDeg, -360, 360)) {
      return { ok: false, error: `Solid "${solid.id}" rotationDeg must be a finite 3-tuple in [-360, 360].` };
    }
    if (solid.localExplodeOffset !== undefined && !isFiniteTuple3(solid.localExplodeOffset, -15, 15)) {
      return { ok: false, error: `Solid "${solid.id}" localExplodeOffset must be a finite 3-tuple in [-15, 15].` };
    }
    if (!isValidHexColor(solid.color)) {
      return { ok: false, error: `Solid "${solid.id}" has invalid hex color.` };
    }
    if (typeof solid.opacity !== 'number' || !Number.isFinite(solid.opacity) || solid.opacity < 0.12 || solid.opacity > 1.0) {
      return { ok: false, error: `Solid "${solid.id}" opacity must be finite in [0.12, 1.0].` };
    }
    if (typeof solid.clippable !== 'boolean') {
      return { ok: false, error: `Solid "${solid.id}" clippable must be a boolean.` };
    }
    if (typeof solid.receiptId !== 'string' || solid.receiptId.length === 0 || FORBIDDEN_KEYS.has(solid.receiptId)) {
      return { ok: false, error: `Solid "${solid.id}" has an invalid or missing receiptId.` };
    }
    if (!Object.prototype.hasOwnProperty.call(scene.receipts, solid.receiptId)) {
      return { ok: false, error: `Solid "${solid.id}" references missing receipt "${solid.receiptId}".` };
    }
    const receipt = scene.receipts[solid.receiptId];
    if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
      return { ok: false, error: `Receipt "${solid.receiptId}" is invalid.` };
    }
    if (receipt.id !== solid.receiptId) {
      return { ok: false, error: `Receipt key "${solid.receiptId}" does not match receipt.id.` };
    }
    if (!isSafeHttpsUrl(receipt.sourceUrl)) {
      return { ok: false, error: `Receipt "${solid.receiptId}" has an invalid or non-HTTPS sourceUrl.` };
    }
    if (
      typeof receipt.verbatimQuote !== 'string' ||
      receipt.verbatimQuote.trim().length === 0 ||
      receipt.verbatimQuote.length > 600
    ) {
      return { ok: false, error: `Receipt "${solid.receiptId}" must include a non-empty verbatimQuote (<= 600 chars).` };
    }
    if (!isValidIsoTimestamp(receipt.observedAt)) {
      return { ok: false, error: `Receipt "${solid.receiptId}" has an invalid ISO-8601 observedAt timestamp.` };
    }
    if (!EVIDENCE_TIERS.has(receipt.evidenceTier)) {
      return { ok: false, error: `Receipt "${solid.receiptId}" has an invalid evidenceTier.` };
    }
    if (solid.evidenceTier !== receipt.evidenceTier) {
      return {
        ok: false,
        error: `Solid "${solid.id}" evidenceTier (${solid.evidenceTier}) does not match receipt "${solid.receiptId}" (${receipt.evidenceTier}).`,
      };
    }
    if (receipt.metrics !== undefined && (!Array.isArray(receipt.metrics) || receipt.metrics.length > 8)) {
      return { ok: false, error: `Receipt "${solid.receiptId}" metrics must be an array of at most 8 items.` };
    }
  }

  return { ok: true };
}

function clamp(val, min, max) {
  return Math.min(max, Math.max(min, val));
}

function showBanner(message, variant = 'info') {
  if (!message) {
    dom.statusBanner.hidden = true;
    dom.statusBanner.textContent = '';
    dom.statusBanner.className = 'status-banner';
    dom.statusBanner.setAttribute('role', 'status');
    dom.statusBanner.setAttribute('aria-live', 'polite');
    return;
  }
  dom.statusBanner.hidden = false;
  dom.statusBanner.className = `status-banner is-${variant}`;
  dom.statusBanner.setAttribute('role', variant === 'error' ? 'alert' : 'status');
  dom.statusBanner.setAttribute('aria-live', variant === 'error' ? 'assertive' : 'polite');
  dom.statusBanner.textContent = message;
}

function syncExplodeSliderUI(pct) {
  const value = clamp(Math.round(Number(pct) || 0), 0, 100);
  const minVal = dom.explodeSlider.min || '0';
  const maxVal = dom.explodeSlider.max || '100';
  const valueText = value === 0 ? '0% Together' : (value === 100 ? '100% Apart' : `${value}% Apart`);
  dom.explodeSlider.value = String(value);
  dom.explodeSlider.setAttribute('aria-valuetext', valueText);
  // Sync custom properties explicitly so Safari (without typed attr()) renders active fill accurately
  dom.explodeSlider.style.setProperty('--attr-min', minVal);
  dom.explodeSlider.style.setProperty('--attr-max', maxVal);
  dom.explodeSlider.style.setProperty('--control-value', String(value));
  dom.explodeReadout.textContent = `${value}%`;
  return value;
}

function syncCutawayButtonUI() {
  dom.cutawayToggle.setAttribute('aria-pressed', state.cutawayEnabled ? 'true' : 'false');
  dom.cutawayStateText.textContent = state.cutawayEnabled ? 'ON' : 'OFF';
}

function syncLabelsButtonUI() {
  if (!dom.labelsToggle || !dom.labelsStateText) return;
  dom.labelsToggle.setAttribute('aria-pressed', state.labelsEnabled ? 'true' : 'false');
  dom.labelsStateText.textContent = state.labelsEnabled ? 'ON' : 'OFF';
}

function syncPresetButtonsUI(presetId) {
  state.activePreset = presetId || null;
  for (const btn of dom.presetButtons) {
    const matches = Boolean(presetId && btn.dataset.preset === presetId);
    btn.setAttribute('aria-pressed', matches ? 'true' : 'false');
  }
}

function probeWebGLSupport() {
  try {
    const testCanvas = document.createElement('canvas');
    testCanvas.width = 1;
    testCanvas.height = 1;
    const gl = testCanvas.getContext('webgl2', { antialias: true })
      || testCanvas.getContext('webgl', { antialias: true });
    if (!gl) return false;
    const ext = gl.getExtension('WEBGL_lose_context');
    if (ext) ext.loseContext();
    return true;
  } catch {
    return false;
  }
}

function activateCanvas2DFallback(useSecondaryCanvas = false) {
  state.rendererMode = 'canvas2d';
  if (renderer) {
    try {
      renderer.dispose();
    } catch {
      // Ignore cleanup errors on lost context
    }
    renderer = null;
  }

  let targetCanvas = useSecondaryCanvas ? dom.fallbackCanvas : dom.cutawayCanvas;
  let context = null;
  try {
    context = targetCanvas.getContext('2d');
  } catch {
    context = null;
  }

  if (!context && targetCanvas !== dom.fallbackCanvas) {
    targetCanvas = dom.fallbackCanvas;
    try {
      context = targetCanvas.getContext('2d');
    } catch {
      context = null;
    }
  }

  if (targetCanvas === dom.fallbackCanvas) {
    dom.cutawayCanvas.hidden = true;
    dom.fallbackCanvas.hidden = false;
  } else {
    dom.cutawayCanvas.hidden = false;
    dom.fallbackCanvas.hidden = true;
  }

  activeCanvas = targetCanvas;
  ctx2d = context;
  bindCanvasPointerEvents(activeCanvas);
  resizeViewport();
  renderFrame();
}

function initRenderer() {
  if (probeWebGLSupport()) {
    try {
      const webglRenderer = new THREE.WebGLRenderer({
        canvas: dom.cutawayCanvas,
        antialias: true,
        alpha: true,
        preserveDrawingBuffer: true,
      });
      if (webglRenderer.getContext()) {
        renderer = webglRenderer;
        state.rendererMode = 'webgl';
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.localClippingEnabled = state.cutawayEnabled;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.15;
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.setClearColor(0x090d14, 0);

        threeScene = new THREE.Scene();
        camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.1, 320);

        const ambient = new THREE.AmbientLight(0xdbe7f5, 0.8);
        const hemi = new THREE.HemisphereLight(0x93c5fd, 0x0f172a, 0.88);
        const keyLight = new THREE.DirectionalLight(0xffffff, 1.38);
        keyLight.position.set(10, 16, 12);
        const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.78);
        rimLight.position.set(-11, 8, -10);
        const warmUnder = new THREE.DirectionalLight(0xf97316, 0.28);
        warmUnder.position.set(5, -7, 7);

        threeScene.add(ambient, hemi, keyLight, rimLight, warmUnder);

        modelRoot = new THREE.Group();
        helperRoot = new THREE.Group();
        threeScene.add(helperRoot, modelRoot);

        dom.cutawayCanvas.addEventListener('webglcontextlost', (event) => {
          event.preventDefault();
          activateCanvas2DFallback(true);
        });

        activeCanvas = dom.cutawayCanvas;
        bindCanvasPointerEvents(activeCanvas);
        resizeViewport();
        return;
      }
    } catch {
      // Fall through cleanly to Canvas2D fallback
    }
  }

  activateCanvas2DFallback(false);
}

function disposeGroup(group) {
  if (!group) return;
  while (group.children.length > 0) {
    const child = group.children[0];
    group.remove(child);
    child.traverse((obj) => {
      if (obj.geometry && typeof obj.geometry.dispose === 'function') {
        obj.geometry.dispose();
      }
      if (obj.material) {
        if (Array.isArray(obj.material)) {
          for (const mat of obj.material) {
            if (mat && typeof mat.dispose === 'function') mat.dispose();
          }
        } else if (typeof obj.material.dispose === 'function') {
          obj.material.dispose();
        }
      }
    });
  }
}

function buildSolidGeometry(solid) {
  return createSolidGeometry(THREE, solid);
}

function buildRingCenterlineGeometry(majorRadius, segments = 64) {
  const vertices = [];
  const r = Math.max(0.12, majorRadius);
  for (let i = 0; i < segments; i += 1) {
    const a0 = (i / segments) * Math.PI * 2;
    const a1 = ((i + 1) / segments) * Math.PI * 2;
    vertices.push(
      Math.cos(a0) * r, Math.sin(a0) * r, 0,
      Math.cos(a1) * r, Math.sin(a1) * r, 0
    );
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  return geo;
}

function buildBallMeridianGeometry(sx, sy, sz, segments = 48) {
  const vertices = [];
  const scaleY = sy / sx;
  const scaleZ = sz / sx;
  const r = sx * 1.004;

  // XY meridian
  for (let i = 0; i < segments; i++) {
    const a0 = (i / segments) * Math.PI * 2;
    const a1 = ((i + 1) / segments) * Math.PI * 2;
    vertices.push(
      Math.cos(a0) * r, Math.sin(a0) * r * scaleY, 0,
      Math.cos(a1) * r, Math.sin(a1) * r * scaleY, 0
    );
  }
  // XZ equator
  for (let i = 0; i < segments; i++) {
    const a0 = (i / segments) * Math.PI * 2;
    const a1 = ((i + 1) / segments) * Math.PI * 2;
    vertices.push(
      Math.cos(a0) * r, 0, Math.sin(a0) * r * scaleZ,
      Math.cos(a1) * r, 0, Math.sin(a1) * r * scaleZ
    );
  }
  // YZ meridian
  for (let i = 0; i < segments; i++) {
    const a0 = (i / segments) * Math.PI * 2;
    const a1 = ((i + 1) / segments) * Math.PI * 2;
    vertices.push(
      0, Math.cos(a0) * r * scaleY, Math.sin(a0) * r * scaleZ,
      0, Math.cos(a1) * r * scaleY, Math.sin(a1) * r * scaleZ
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  return geo;
}

function buildEdgeGeometry(solid, mainGeo, isSplitHalf = false) {
  const sx = Math.max(0.08, Number(solid.size?.[0]) || 1);
  const sy = Math.max(0.08, Number(solid.size?.[1]) || 1);
  const sz = Math.max(0.08, Number(solid.size?.[2]) || 1);
  const isUnverified = solid.evidenceTier === 'unverified';

  if (isSplitHalf) {
    return new THREE.EdgesGeometry(mainGeo, 24);
  }

  if (solid.kind === 'ball') {
    return buildBallMeridianGeometry(sx, sy, sz);
  }

  if (solid.kind === 'ring') {
    if (isUnverified) {
      return buildRingCenterlineGeometry(sx + sy * 1.15, 72);
    }
    const lowTorus = new THREE.TorusGeometry(sx, sy * 1.01, 12, 36);
    const out = new THREE.EdgesGeometry(lowTorus, 16);
    lowTorus.dispose();
    return out;
  }

  return new THREE.EdgesGeometry(mainGeo, 18);
}

function buildSceneHelpers(scene) {
  if (!helperRoot) return;
  disposeGroup(helperRoot);

  // Subtle floor grid
  floorGrid = new THREE.GridHelper(22, 24, 0x2c3f5c, 0x162133);
  if (Array.isArray(floorGrid.material)) {
    for (const mat of floorGrid.material) {
      mat.transparent = true;
      mat.opacity = 0.45;
    }
  } else {
    floorGrid.material.transparent = true;
    floorGrid.material.opacity = 0.45;
  }
  helperRoot.add(floorGrid);

  // Dashed explode axis
  const axisRaw = Array.isArray(scene.explodeAxis) && scene.explodeAxis.length === 3
    ? scene.explodeAxis
    : [0, 1, 0];
  const axisVec = new THREE.Vector3(
    Number(axisRaw[0]) || 0,
    Number(axisRaw[1]) || 0,
    Number(axisRaw[2]) || 0
  );
  if (axisVec.lengthSq() < 1e-6) axisVec.set(0, 1, 0);
  axisVec.normalize();

  const axisPoints = [
    axisVec.clone().multiplyScalar(-5),
    axisVec.clone().multiplyScalar(5),
  ];
  const axisGeo = new THREE.BufferGeometry().setFromPoints(axisPoints);
  const axisMat = new THREE.LineDashedMaterial({
    color: AXIS_HEX,
    dashSize: 0.28,
    gapSize: 0.18,
    transparent: true,
    opacity: 0.48,
  });
  explodeAxisLine = new THREE.Line(axisGeo, axisMat);
  explodeAxisLine.computeLineDistances();
  helperRoot.add(explodeAxisLine);

  // Subtle cutaway section-plane indicator frame
  const hasClippable = scene.solids.some((s) => Boolean(s.clippable));
  const frameSize = 8.4;
  const half = frameSize / 2;
  const framePoints = [
    new THREE.Vector3(-half, -half, 0),
    new THREE.Vector3(half, -half, 0),
    new THREE.Vector3(half, half, 0),
    new THREE.Vector3(-half, half, 0),
    new THREE.Vector3(-half, -half, 0),
  ];
  const frameGeo = new THREE.BufferGeometry().setFromPoints(framePoints);
  const frameMat = new THREE.LineDashedMaterial({
    color: AXIS_HEX,
    dashSize: 0.35,
    gapSize: 0.22,
    transparent: true,
    opacity: 0.24,
  });
  cutawayPlaneHelper = new THREE.Line(frameGeo, frameMat);
  cutawayPlaneHelper.computeLineDistances();

  const quat = new THREE.Quaternion().setFromUnitVectors(
    new THREE.Vector3(0, 0, 1),
    clipPlane.normal.clone().normalize()
  );
  cutawayPlaneHelper.quaternion.copy(quat);
  cutawayPlaneHelper.position.copy(clipPlane.normal).multiplyScalar(-clipPlane.constant);
  cutawayPlaneHelper.visible = Boolean(state.cutawayEnabled && hasClippable);
  helperRoot.add(cutawayPlaneHelper);
}

function getActivePieceBoxes() {
  const boxes = [];
  for (const entry of solidEntries) {
    if (state.rendererMode === 'webgl') {
      if (entry.isSplitShell && entry.meshBack) {
        entry.meshBack.updateWorldMatrix(true, false);
        boxes.push(new THREE.Box3().setFromObject(entry.meshBack));
        if (!state.cutawayEnabled && entry.meshFront && entry.frontHolder?.visible) {
          entry.meshFront.updateWorldMatrix(true, false);
          boxes.push(new THREE.Box3().setFromObject(entry.meshFront));
        }
        continue;
      }
      if (entry.mesh) {
        entry.mesh.updateWorldMatrix(true, false);
        boxes.push(new THREE.Box3().setFromObject(entry.mesh));
        continue;
      }
    }
    if (entry.baseBox) {
      const off = entry.currentOffset || new THREE.Vector3();
      boxes.push(entry.baseBox.clone().translate(off));
    } else {
      const [wx, wy, wz] = entry.worldPos || [0, 0, 0];
      const sx = Number(entry.solid.size?.[0]) || 1;
      const sy = Number(entry.solid.size?.[1]) || 1;
      const sz = Number(entry.solid.size?.[2]) || 1;
      boxes.push(new THREE.Box3(
        new THREE.Vector3(wx - sx * 0.5, wy - sy * 0.5, wz - sz * 0.5),
        new THREE.Vector3(wx + sx * 0.5, wy + sy * 0.5, wz + sz * 0.5)
      ));
    }
  }
  return boxes;
}

function getSceneBounds() {
  const pieceBoxes = getActivePieceBoxes();
  if (pieceBoxes.length === 0) {
    return {
      minY: -2,
      maxY: 2,
      center: new THREE.Vector3(0, 0, 0),
      radius: 5,
      box: new THREE.Box3(new THREE.Vector3(-2, -2, -2), new THREE.Vector3(2, 2, 2)),
      pieceBoxes: [],
    };
  }
  const box = new THREE.Box3();
  for (const pb of pieceBoxes) {
    if (!pb.isEmpty()) box.union(pb);
  }
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);
  return {
    minY: box.min.y,
    maxY: box.max.y,
    center,
    radius: Math.max(2.5, size.length() * 0.5),
    box,
    pieceBoxes,
  };
}

function updateHelperPositions(bounds) {
  if (!state.scene || state.rendererMode !== 'webgl') return;
  if (floorGrid) {
    floorGrid.position.y = bounds.minY - 0.85;
  }
  if (explodeAxisLine) {
    const axisRaw = Array.isArray(state.scene.explodeAxis) && state.scene.explodeAxis.length === 3
      ? state.scene.explodeAxis
      : [0, 1, 0];
    const axisVec = new THREE.Vector3(
      Number(axisRaw[0]) || 0,
      Number(axisRaw[1]) || 0,
      Number(axisRaw[2]) || 0
    );
    if (axisVec.lengthSq() < 1e-6) axisVec.set(0, 1, 0);
    axisVec.normalize();

    const span = Math.max(4.0, (bounds.maxY - bounds.minY) * 0.55 + 1.2);
    const start = bounds.center.clone().addScaledVector(axisVec, -span);
    const end = bounds.center.clone().addScaledVector(axisVec, span);
    const posAttr = explodeAxisLine.geometry.getAttribute('position');
    posAttr.setXYZ(0, start.x, start.y, start.z);
    posAttr.setXYZ(1, end.x, end.y, end.z);
    posAttr.needsUpdate = true;
    explodeAxisLine.computeLineDistances();
  }
  if (cutawayPlaneHelper) {
    const planePoint = clipPlane.normal.clone().multiplyScalar(-clipPlane.constant);
    const distFromPlane = clipPlane.distanceToPoint(bounds.center);
    cutawayPlaneHelper.position.copy(bounds.center).addScaledVector(clipPlane.normal, -distFromPlane);
    if (!Number.isFinite(cutawayPlaneHelper.position.x)) {
      cutawayPlaneHelper.position.copy(planePoint);
    }
  }
}

function updateExplodePositions({ render = true } = {}) {
  if (!state.scene) return;
  const t = clamp(state.explodePct / 100, 0, 1);

  for (const entry of solidEntries) {
    const pos = entry.solid.position || [0, 0, 0];
    const px = Number(pos[0] || 0);
    const py = Number(pos[1] || 0);
    const pz = Number(pos[2] || 0);

    if (entry.isSplitShell && entry.backHolder && entry.frontHolder) {
      const ba = entry.backAway || new THREE.Vector3();
      const fa = entry.frontAway || new THREE.Vector3();
      const bx = px + ba.x * t;
      const by = py + ba.y * t;
      const bz = pz + ba.z * t;
      entry.backHolder.position.set(bx, by, bz);
      entry.frontHolder.position.set(px + fa.x * t, py + fa.y * t, pz + fa.z * t);
      entry.backHolder.updateMatrixWorld(true);
      entry.frontHolder.updateMatrixWorld(true);
      entry.worldPos = [bx, by, bz];
      entry.currentOffset = ba.clone().multiplyScalar(t);
    } else {
      const aw = entry.away || new THREE.Vector3();
      const wx = px + aw.x * t;
      const wy = py + aw.y * t;
      const wz = pz + aw.z * t;
      entry.worldPos = [wx, wy, wz];
      entry.currentOffset = aw.clone().multiplyScalar(t);
      if (entry.holder) {
        entry.holder.position.set(wx, wy, wz);
        entry.holder.updateMatrixWorld(true);
      }
    }
  }

  const bounds = getSceneBounds();
  updateHelperPositions(bounds);
  fitCameraToSafeViewport(false, { expandOnly: state.holdView });
  if (render) {
    renderFrame();
  }
}

function applyCutawayClipping({ render = true } = {}) {
  syncCutawayButtonUI();
  if (state.rendererMode === 'webgl' && renderer) {
    let hasUnSplitClippable = false;
    const hasClippable = solidEntries.some((entry) => Boolean(entry.solid.clippable));
    for (const entry of solidEntries) {
      if (entry.isSplitShell && entry.frontHolder) {
        entry.frontHolder.visible = !state.cutawayEnabled;
      } else if (entry.solid.clippable && entry.material && entry.edgeMaterial) {
        hasUnSplitClippable = true;
        const planes = state.cutawayEnabled ? [clipPlane] : [];
        entry.material.clippingPlanes = planes;
        entry.edgeMaterial.clippingPlanes = planes;
        entry.material.needsUpdate = true;
      }
    }
    renderer.localClippingEnabled = Boolean(state.cutawayEnabled && hasUnSplitClippable);
    if (cutawayPlaneHelper) {
      cutawayPlaneHelper.visible = Boolean(state.cutawayEnabled && hasClippable);
    }
  }
  if (!state.holdView) {
    fitCameraToSafeViewport(false);
  }
  if (render) {
    renderFrame();
  }
}

function applySelectionStyles({ render = true } = {}) {
  for (const entry of solidEntries) {
    const isSelected = entry.solid.id === state.selectedSolidId;
    const isUnverified = entry.solid.evidenceTier === 'unverified';
    const btn = layerButtonsById.get(entry.solid.id);
    if (btn) {
      btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
      btn.classList.toggle('is-selected', isSelected);
    }

    const calloutBtn = calloutButtonsById.get(entry.solid.id);
    if (calloutBtn) {
      calloutBtn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
      calloutBtn.classList.toggle('is-selected', isSelected);
    }

    if (entry.material && entry.edgeMaterial) {
      if (isSelected) {
        entry.material.emissive.setHex(isUnverified ? UNVERIFIED_HEX : SELECT_HEX);
        entry.material.emissiveIntensity = isUnverified ? 0.22 : (entry.solid.role === 'shell' ? 0.28 : 0.46);
        entry.edgeMaterial.color.setHex(SELECT_HEX);
        entry.edgeMaterial.opacity = 1.0;
      } else {
        entry.material.emissive.copy(entry.baseColor);
        entry.material.emissiveIntensity = entry.baseEmissiveIntensity;
        entry.edgeMaterial.color.copy(entry.baseEdgeColor);
        entry.edgeMaterial.opacity = entry.baseEdgeOpacity;
      }
    }
  }
  if (render) {
    renderFrame();
  }
}

function formatCreditLabel(scene) {
  const cost = Number(scene?.creditCost ?? 0);
  if (!Number.isFinite(cost) || cost <= 0) {
    if (scene?.mode === 'ticker' || scene?.mode === 'protein') {
      return '0 credits bundled';
    }
    return '0 credits keyless';
  }
  const unit = cost === 1 ? 'credit' : 'credits';
  const provider = scene?.mode === 'repo' || scene?.mode === 'url' ? 'Firecrawl' : 'Alexandria';
  return `${cost} ${unit} ${provider}`;
}

function renderReceipt(solidId) {
  if (!state.scene) return;
  const entry = solidEntries.find((item) => item.solid.id === solidId) || solidEntries[0];
  if (!entry) return;

  const { solid, group } = entry;
  const receipt = Object.prototype.hasOwnProperty.call(state.scene.receipts || {}, solid.receiptId)
    ? state.scene.receipts[solid.receiptId]
    : null;

  dom.receiptSolidSwatch.style.backgroundColor = isValidHexColor(solid.color) ? solid.color : '#f97316';
  dom.receiptSolidLabel.textContent = solid.label || solid.id;

  const groupLabel = group?.label ? ` - ${group.label}` : '';
  dom.receiptSolidMeta.textContent = `${String(solid.role || 'layer').toUpperCase()} - ${String(solid.kind || 'box').toUpperCase()}${groupLabel}`;

  const tier = receipt && EVIDENCE_TIERS.has(receipt.evidenceTier) && receipt.evidenceTier === solid.evidenceTier
    ? receipt.evidenceTier
    : 'unverified';
  dom.receiptTier.classList.remove('is-verified', 'is-experimental', 'is-unverified');
  if (tier === 'verified') {
    dom.receiptTier.classList.add('is-verified');
    dom.receiptTierText.textContent = 'Verified';
  } else if (tier === 'experimental') {
    dom.receiptTier.classList.add('is-experimental');
    dom.receiptTierText.textContent = 'Experimental';
  } else {
    dom.receiptTier.classList.add('is-unverified');
    dom.receiptTierText.textContent = 'No Evidence Tag - Unverified';
  }

  if (!receipt) {
    dom.receiptTitle.textContent = solid.label || 'Missing Receipt';
    dom.receiptSourceMeta.textContent = 'No matching receipt entry';
    dom.receiptPath.textContent = '-';
    dom.receiptQuote.textContent = 'No primary quote found for this solid.';
    dom.receiptMetrics.replaceChildren();
    dom.receiptMetricsSection.hidden = true;
    dom.receiptObserved.textContent = '';
    dom.receiptLink.hidden = true;
    dom.receiptLink.removeAttribute('href');
    return;
  }

  dom.receiptTitle.textContent = receipt.title || solid.label;
  dom.receiptSourceMeta.textContent = [receipt.badge, receipt.sourceTool].filter(Boolean).join(' - ');
  dom.receiptPath.textContent = receipt.sourcePath || '-';
  dom.receiptQuote.textContent = receipt.verbatimQuote || 'No verbatim quote provided.';

  const metrics = Array.isArray(receipt.metrics) ? receipt.metrics : [];
  const metricNodes = [];
  for (const metric of metrics) {
    if (!metric || typeof metric !== 'object') continue;
    const item = document.createElement('div');
    item.className = 'metric-item';
    const dt = document.createElement('dt');
    dt.textContent = String(metric.label ?? '');
    const dd = document.createElement('dd');
    dd.textContent = String(metric.value ?? '');
    item.append(dt, dd);
    metricNodes.push(item);
  }
  dom.receiptMetrics.replaceChildren(...metricNodes);
  dom.receiptMetricsSection.hidden = metricNodes.length === 0;

  dom.receiptObserved.textContent = receipt.observedAt ? `Observed ${receipt.observedAt}` : '';

  if (isSafeHttpsUrl(receipt.sourceUrl)) {
    dom.receiptLink.href = receipt.sourceUrl;
    dom.receiptLink.hidden = false;
    dom.receiptLink.textContent = 'Open Primary Source ->';
  } else {
    dom.receiptLink.hidden = true;
    dom.receiptLink.removeAttribute('href');
  }
}

function selectSolid(solidId, { scrollButtonIntoView = false, render = true } = {}) {
  const entry = solidEntries.find((item) => item.solid.id === solidId);
  if (!entry) return;
  state.selectedSolidId = entry.solid.id;
  applySelectionStyles({ render });
  renderReceipt(entry.solid.id);

  if (scrollButtonIntoView) {
    const btn = layerButtonsById.get(entry.solid.id);
    if (btn && typeof btn.scrollIntoView === 'function') {
      btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }
}

function buildLayerStrip(scene) {
  layerButtonsById = new Map();
  const groupOrder = new Map();
  for (const group of scene.groups || []) {
    groupOrder.set(group.id, Number(group.order) || 0);
  }

  const orderedSolids = [...scene.solids].sort((a, b) => {
    const ga = groupOrder.get(a.groupId) ?? 0;
    const gb = groupOrder.get(b.groupId) ?? 0;
    if (ga !== gb) return ga - gb;
    if (a.role === 'shell' && b.role !== 'shell') return -1;
    if (b.role === 'shell' && a.role !== 'shell') return 1;
    return 0;
  });

  const nodes = [];
  for (const solid of orderedSolids) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'layer-btn';
    if (solid.evidenceTier === 'unverified') {
      btn.classList.add('is-unverified');
    }
    btn.dataset.solidId = solid.id;
    btn.dataset.role = solid.role || 'layer';
    btn.setAttribute('aria-pressed', 'false');

    const dot = document.createElement('span');
    dot.className = 'layer-dot';
    dot.setAttribute('aria-hidden', 'true');
    dot.style.backgroundColor = isValidHexColor(solid.color) ? solid.color : '#38bdf8';

    const labelSpan = document.createElement('span');
    labelSpan.textContent = solid.label || solid.id;

    btn.append(dot, labelSpan);
    btn.addEventListener('click', () => {
      selectSolid(solid.id);
    });

    layerButtonsById.set(solid.id, btn);
    nodes.push(btn);
  }

  dom.layerStrip.replaceChildren(...nodes);
  initLayerStripScrollHints();
}

function initLayerStripScrollHints() {
  if (!dom.layerStrip) return;
  if (layerStripObserver) {
    layerStripObserver.disconnect();
    layerStripObserver = null;
  }
  dom.layerStrip.classList.remove('more-start', 'more-end');
  if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('animation-timeline', 'scroll()')) {
    return;
  }
  if (typeof IntersectionObserver !== 'function') return;
  const first = dom.layerStrip.firstElementChild;
  const last = dom.layerStrip.lastElementChild;
  if (!first || !last) return;
  layerStripObserver = new IntersectionObserver(
    (entries) => {
      for (const { target, intersectionRatio } of entries) {
        if (target === first) dom.layerStrip.classList.toggle('more-start', intersectionRatio < 1);
        if (target === last) dom.layerStrip.classList.toggle('more-end', intersectionRatio < 1);
      }
    },
    { root: dom.layerStrip, threshold: 1, rootMargin: '1px' }
  );
  layerStripObserver.observe(first);
  layerStripObserver.observe(last);
}

function measureCalloutPillMetrics(maxPillWidth) {
  pillMetricsById = new Map();
  cachedPillMaxWidth = maxPillWidth;
  if (!dom.calloutLayer || calloutButtonsById.size === 0) return;

  const wasLayerHidden = dom.calloutLayer.hidden;
  dom.calloutLayer.hidden = false;
  const prevVis = [];
  for (const [id, btn] of calloutButtonsById.entries()) {
    prevVis.push([btn, btn.hidden, btn.style.visibility]);
    btn.style.maxWidth = `${maxPillWidth}px`;
    btn.style.visibility = 'hidden';
    btn.hidden = false;
    void id;
  }
  // Single batched layout read pass (zero per-frame reflow thrashing)
  for (const [id, btn] of calloutButtonsById.entries()) {
    pillMetricsById.set(id, {
      w: Math.min(maxPillWidth, btn.offsetWidth || maxPillWidth),
      h: btn.offsetHeight || 26,
    });
  }
  for (const [btn, wasHidden, oldVis] of prevVis) {
    btn.hidden = wasHidden;
    btn.style.visibility = oldVis;
  }
  dom.calloutLayer.hidden = wasLayerHidden;
}

function buildCalloutNodes(scene) {
  calloutButtonsById = new Map();
  visibleCalloutIds = [];
  if (!dom.calloutLayer || !dom.calloutSvg) return;

  const nodes = [];
  for (const solid of scene.solids || []) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'callout-pill';
    if (solid.evidenceTier === 'unverified') {
      btn.classList.add('is-unverified');
    }
    btn.dataset.solidId = solid.id;
    btn.dataset.role = solid.role || 'layer';
    btn.setAttribute('aria-pressed', 'false');
    btn.title = solid.label || solid.id;
    btn.hidden = true;

    const dot = document.createElement('span');
    dot.className = 'callout-pill-dot';
    dot.setAttribute('aria-hidden', 'true');
    dot.style.backgroundColor = isValidHexColor(solid.color) ? solid.color : '#38bdf8';

    const labelSpan = document.createElement('span');
    labelSpan.className = 'callout-pill-text';
    labelSpan.textContent = solid.label || solid.id;

    btn.append(dot, labelSpan);
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      selectSolid(solid.id, { scrollButtonIntoView: true });
    });

    calloutButtonsById.set(solid.id, btn);
    nodes.push(btn);
  }

  dom.calloutLayer.replaceChildren(...nodes);
  dom.calloutSvg.replaceChildren();
  pillMetricsById = new Map();
  cachedPillMaxWidth = 0;
  lastCalloutSideById = new Map();
}

function projectWorldPoint(wx, wy, wz, width, height) {
  if (state.rendererMode === 'webgl' && camera) {
    _projVec.set(wx, wy, wz).project(camera);
    if (
      !Number.isFinite(_projVec.x) ||
      !Number.isFinite(_projVec.y) ||
      !Number.isFinite(_projVec.z) ||
      _projVec.z > 1 ||
      _projVec.z < -1 ||
      _projVec.x < -0.985 ||
      _projVec.x > 0.985 ||
      _projVec.y < -0.985 ||
      _projVec.y > 0.985
    ) {
      return null;
    }
    return {
      x: (_projVec.x * 0.5 + 0.5) * width,
      y: (-_projVec.y * 0.5 + 0.5) * height,
      z: _projVec.z,
      ndcX: _projVec.x,
      ndcY: _projVec.y,
    };
  }
  const p = projectPoint2D(wx, wy, wz, width, height);
  if (p.x < 4 || p.x > width - 4 || p.y < 4 || p.y > height - 4) {
    return null;
  }
  return {
    x: p.x,
    y: p.y,
    z: p.depth,
    ndcX: (p.x / width) * 2 - 1,
    ndcY: -(p.y / height) * 2 + 1,
  };
}

function getLocalSurfaceSamples(solid) {
  const sx = Number(solid.size?.[0]) || 1;
  const sy = Number(solid.size?.[1]) || 1;
  const sz = Number(solid.size?.[2]) || 1;
  const pts = [];

  if (solid.kind === 'box') {
    const hx = sx * 0.5;
    const hy = sy * 0.5;
    const hz = sz * 0.5;
    const qx = hx * 0.55;
    const qy = hy * 0.55;
    const qz = hz * 0.55;
    // Sample interior face points (strictly inside faces, away from grazing silhouette edges)
    for (const s of [-1, 1]) {
      pts.push([s * hx, 0, 0], [s * hx, qy, qz], [s * hx, -qy, qz], [s * hx, qy, -qz], [s * hx, -qy, -qz]);
      pts.push([0, s * hy, 0], [qx, s * hy, qz], [-qx, s * hy, qz], [qx, s * hy, -qz], [-qx, s * hy, -qz]);
      pts.push([0, 0, s * hz], [qx, qy, s * hz], [-qx, qy, s * hz], [qx, -qy, s * hz], [-qx, -qy, s * hz]);
    }
    return pts;
  }

  if (solid.kind === 'ring') {
    const major = Math.max(0.12, sx);
    const tube = Math.min(major * 0.45, Math.max(0.04, sy * 0.6));
    const count = 24;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      pts.push([major * ca, major * sa, 0]);
      pts.push([(major + tube * 0.5) * ca, (major + tube * 0.5) * sa, 0]);
    }
    return pts;
  }

  if (solid.kind === 'ball') {
    const r = Math.max(0.08, sx);
    const syScale = sy / r;
    const szScale = sz / r;
    const rings = [-0.75, -0.45, -0.15, 0.15, 0.45, 0.75];
    for (const sinPhi of rings) {
      const cosPhi = Math.sqrt(Math.max(0.04, 1 - sinPhi * sinPhi));
      const count = 16;
      for (let i = 0; i < count; i++) {
        const theta = (i / count) * Math.PI * 2;
        pts.push([r * cosPhi * Math.cos(theta), r * sinPhi * syScale, r * cosPhi * Math.sin(theta) * szScale]);
      }
    }
    return pts;
  }

  // cyl or tube: sample azimuthal points across 9 vertical heights so tall connectors find unobstructed gaps
  const rTop = Math.max(0.08, sx);
  const rBot = Math.max(0.08, sz);
  const h = Math.max(0.08, sy);
  const hFracs = [-0.44, -0.33, -0.22, -0.11, 0, 0.11, 0.22, 0.33, 0.44];
  for (const hf of hFracs) {
    const t = hf + 0.5;
    const rad = rBot + (rTop - rBot) * t;
    const count = 8;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      pts.push([rad * Math.cos(a), hf * h, rad * Math.sin(a)]);
    }
  }
  return pts;
}

function getAllPickableMeshes() {
  const meshes = [];
  for (const entry of solidEntries) {
    if (entry.isSplitShell) {
      if (entry.meshBack) meshes.push(entry.meshBack);
      if (!state.cutawayEnabled && entry.meshFront && entry.frontHolder?.visible) {
        meshes.push(entry.meshFront);
      }
    } else if (entry.mesh) {
      meshes.push(entry.mesh);
    }
  }
  return meshes;
}

function getGeometryFaceCentroids(geometry, maxSamples = 56) {
  const pos = geometry?.getAttribute('position');
  if (!pos || pos.count < 3) return [];
  const triCount = Math.floor(pos.count / 3);
  const step = Math.max(1, Math.floor(triCount / maxSamples));
  const pts = [];
  for (let t = 0; t < triCount; t += step) {
    const i = t * 3;
    pts.push([
      (pos.getX(i) + pos.getX(i + 1) + pos.getX(i + 2)) / 3,
      (pos.getY(i) + pos.getY(i + 1) + pos.getY(i + 2)) / 3,
      (pos.getZ(i) + pos.getZ(i + 1) + pos.getZ(i + 2)) / 3,
    ]);
  }
  return pts;
}

function resolvePickWinnerAtNdc(ndcX, ndcY, allMeshes, entryById) {
  if (state.rendererMode !== 'webgl' || !camera || allMeshes.length === 0) return null;
  pointerNdc.set(ndcX, ndcY);
  raycaster.setFromCamera(pointerNdc, camera);
  const rawHits = raycaster.intersectObjects(allMeshes, false);
  if (rawHits.length === 0) return null;

  const validHits = rawHits.filter((hit) => {
    const entry = entryById.get(hit.object.userData.solidId);
    if (!entry) return false;
    if (!entry.isSplitShell && state.cutawayEnabled && entry.solid.clippable) {
      return clipPlane.distanceToPoint(hit.point) >= -0.001;
    }
    return true;
  });
  if (validHits.length === 0) return null;

  const firstEntry = entryById.get(validHits[0].object.userData.solidId);
  let chosenHit = validHits[0];
  if (firstEntry && firstEntry.solid.role === 'shell' && Number(firstEntry.solid.opacity ?? 1) < 0.72) {
    const innerFeatureHit = validHits.find((h) => {
      const role = entryById.get(h.object.userData.solidId)?.solid.role;
      return role === 'core' || role === 'connector' || role === 'layer';
    });
    if (innerFeatureHit) {
      chosenHit = innerFeatureHit;
    } else {
      const firstId = firstEntry.solid.id;
      const exitIdx = validHits.findIndex((h, idx) => idx > 0 && h.object.userData.solidId === firstId);
      if (exitIdx > 1) {
        const enclosedShellHit = validHits.slice(1, exitIdx).find((h) => h.object.userData.solidId !== firstId);
        if (enclosedShellHit) {
          chosenHit = enclosedShellHit;
        }
      }
    }
  }
  return {
    winnerId: chosenHit.object.userData.solidId || null,
    validHits,
  };
}

function pointInsideRect(x, y, rect) {
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

function pointToSegmentDistance(pt, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) {
    return Math.hypot(pt.x - a.x, pt.y - a.y);
  }
  const t = clamp(((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq, 0, 1);
  return Math.hypot(pt.x - (a.x + t * dx), pt.y - (a.y + t * dy));
}

function segmentIntersectsRect(a, b, rect) {
  if (pointInsideRect(a.x, a.y, rect) || pointInsideRect(b.x, b.y, rect)) {
    return true;
  }
  if (
    Math.max(a.x, b.x) < rect.left ||
    Math.min(a.x, b.x) > rect.right ||
    Math.max(a.y, b.y) < rect.top ||
    Math.min(a.y, b.y) > rect.bottom
  ) {
    return false;
  }
  const tl = { x: rect.left, y: rect.top };
  const tr = { x: rect.right, y: rect.top };
  const br = { x: rect.right, y: rect.bottom };
  const bl = { x: rect.left, y: rect.bottom };
  return (
    segmentsIntersect(a, b, tl, tr) ||
    segmentsIntersect(a, b, tr, br) ||
    segmentsIntersect(a, b, br, bl) ||
    segmentsIntersect(a, b, bl, tl)
  );
}

function collectVisibleSurfaceAnchors(entry, width, height, forbiddenRects = []) {
  const isAllowedPixel = (rx, ry) => {
    if (rx < 8 || rx > width - 8 || ry < 8 || ry > height - 8) return false;
    for (const rect of forbiddenRects) {
      if (pointInsideRect(rx, ry, rect)) return false;
    }
    return true;
  };

  if (state.rendererMode !== 'webgl' || (!entry.mesh && !entry.meshBack)) {
    const [wx, wy, wz] = entry.worldPos;
    const pt = projectWorldPoint(wx, wy, wz, width, height);
    if (!pt) return [];
    const rx = Math.round(pt.x);
    const ry = Math.round(pt.y);
    if (!isAllowedPixel(rx, ry)) return [];
    return [{
      x: rx,
      y: ry,
      z: pt.z,
      ndcX: (rx / width) * 2 - 1,
      ndcY: -(ry / height) * 2 + 1,
    }];
  }

  const worldPt = new THREE.Vector3();
  const visible = [];
  const seenPixels = new Set();

  const pushSampleFromMesh = (mesh, localPts, checkClipPlane) => {
    mesh.updateWorldMatrix(true, false);
    for (const [lx, ly, lz] of localPts) {
      worldPt.set(lx, ly, lz).applyMatrix4(mesh.matrixWorld);
      if (checkClipPlane && state.cutawayEnabled && entry.solid.clippable && clipPlane.distanceToPoint(worldPt) < 0.03) {
        continue;
      }
      const proj = projectWorldPoint(worldPt.x, worldPt.y, worldPt.z, width, height);
      if (!proj) continue;
      const rx = Math.round(proj.x);
      const ry = Math.round(proj.y);
      if (!isAllowedPixel(rx, ry)) continue;
      const key = `${rx},${ry}`;
      if (seenPixels.has(key)) continue;
      seenPixels.add(key);
      visible.push({
        x: rx,
        y: ry,
        z: proj.z,
        ndcX: (rx / width) * 2 - 1,
        ndcY: -(ry / height) * 2 + 1,
      });
    }
  };

  if (entry.isSplitShell && entry.meshBack) {
    entry.backLocalSamples = entry.backLocalSamples || getGeometryFaceCentroids(entry.meshBack.geometry, 52);
    pushSampleFromMesh(entry.meshBack, entry.backLocalSamples, false);
    if (!state.cutawayEnabled && entry.meshFront && entry.frontHolder?.visible) {
      entry.frontLocalSamples = entry.frontLocalSamples || getGeometryFaceCentroids(entry.meshFront.geometry, 36);
      pushSampleFromMesh(entry.meshFront, entry.frontLocalSamples, false);
    }
    return visible;
  }

  const localPts = entry.localSamples || getLocalSurfaceSamples(entry.solid);
  entry.localSamples = localPts;
  pushSampleFromMesh(entry.mesh, localPts, true);
  return visible;
}

function collectRankedSideAnchors(entry, candidates, side, allMeshes, entryById, minX = 8, maxX = Infinity) {
  if (!candidates || candidates.length === 0) return [];
  // Strictly stay inside the safe corridor; never fall back to points behind label rails
  const corridor = candidates.filter((p) => p.x >= minX && p.x <= maxX);
  if (corridor.length === 0) return [];

  let avgY = 0;
  for (const p of corridor) avgY += p.y;
  avgY /= corridor.length;

  // Prefer points near the target outer side of the mesh, gently favoring mid-height of the solid
  const ranked = [...corridor].sort((a, b) => {
    const scoreA = (side === 'left' ? a.x : -a.x) + Math.abs(a.y - avgY) * 0.25;
    const scoreB = (side === 'left' ? b.x : -b.x) + Math.abs(b.y - avgY) * 0.25;
    return scoreA - scoreB;
  });

  if (state.rendererMode !== 'webgl' || (!entry.mesh && !entry.meshBack)) {
    return ranked.slice(0, 14);
  }

  // Only accept pixels where clicking the exact anchor selects this exact solid
  const winners = [];
  for (let i = 0; i < ranked.length; i++) {
    const pt = ranked[i];
    const pick = resolvePickWinnerAtNdc(pt.ndcX, pt.ndcY, allMeshes, entryById);
    if (pick && pick.winnerId === entry.solid.id) {
      winners.push(pt);
      if (winners.length >= 12) break;
    }
  }
  return winners;
}

function segmentsIntersect(a, b, c, d) {
  const eps = 1e-4;
  if (
    Math.max(a.x, b.x) < Math.min(c.x, d.x) - eps ||
    Math.max(c.x, d.x) < Math.min(a.x, b.x) - eps ||
    Math.max(a.y, b.y) < Math.min(c.y, d.y) - eps ||
    Math.max(c.y, d.y) < Math.min(a.y, b.y) - eps
  ) {
    return false;
  }
  const cross = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const o1 = cross(a, b, c);
  const o2 = cross(a, b, d);
  const o3 = cross(c, d, a);
  const o4 = cross(c, d, b);
  if (((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) && ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps))) {
    return true;
  }
  return false;
}

function getPillDims(solidId, maxPillWidth, fallbackH = 26) {
  const cached = pillMetricsById.get(solidId);
  if (cached) {
    return { w: Math.min(maxPillWidth, cached.w), h: cached.h };
  }
  const btn = calloutButtonsById.get(solidId);
  return {
    w: Math.min(maxPillWidth, btn?.offsetWidth || maxPillWidth),
    h: btn?.offsetHeight || fallbackH,
  };
}

function computeLeaderGeometry(item, railPad, maxPillWidth, width, isCompact, railGutterX) {
  const { w: pillW } = getPillDims(item.entry.solid.id, maxPillWidth);
  const pillEdgeX = item.side === 'left'
    ? railPad + pillW + 2
    : width - railPad - pillW - 2;
  const elbowReach = isCompact ? 10 : 18;

  let elbowX;
  if (typeof railGutterX === 'number' && Number.isFinite(railGutterX)) {
    elbowX = item.side === 'left'
      ? Math.max(pillEdgeX + 4, Math.min(item.ax - 4, railGutterX))
      : Math.min(pillEdgeX - 4, Math.max(item.ax + 4, railGutterX));
  } else {
    elbowX = item.side === 'left'
      ? (item.ax > pillEdgeX + 8 ? Math.min(item.ax - 4, pillEdgeX + elbowReach) : pillEdgeX + 4)
      : (item.ax < pillEdgeX - 8 ? Math.max(item.ax + 4, pillEdgeX - elbowReach) : pillEdgeX - 4);
  }

  return {
    pillW,
    pillEdgeX,
    elbowX,
    a: { x: item.ax, y: item.ay },
    e: { x: elbowX, y: item.ly },
    p: { x: pillEdgeX, y: item.ly },
  };
}

function leadersCross(g1, g2) {
  return (
    segmentsIntersect(g1.a, g1.e, g2.a, g2.e) ||
    segmentsIntersect(g1.a, g1.e, g2.e, g2.p) ||
    segmentsIntersect(g1.e, g1.p, g2.a, g2.e) ||
    segmentsIntersect(g1.e, g1.p, g2.e, g2.p)
  );
}

function uncrossRailLeaders(rail, railPad, maxPillWidth, width, isCompact, railGutterX) {
  if (rail.length < 2) return;
  const maxPasses = 36;
  for (let pass = 0; pass < maxPasses; pass++) {
    let swapped = false;
    const geoms = rail.map((it) => computeLeaderGeometry(it, railPad, maxPillWidth, width, isCompact, railGutterX));
    for (let i = 0; i < rail.length; i++) {
      for (let j = i + 1; j < rail.length; j++) {
        if (!leadersCross(geoms[i], geoms[j])) continue;
        // Try swapping the assigned vertical label slots ly between i and j
        const lyI = rail[i].ly;
        const lyJ = rail[j].ly;
        rail[i].ly = lyJ;
        rail[j].ly = lyI;
        const nextI = computeLeaderGeometry(rail[i], railPad, maxPillWidth, width, isCompact, railGutterX);
        const nextJ = computeLeaderGeometry(rail[j], railPad, maxPillWidth, width, isCompact, railGutterX);
        if (!leadersCross(nextI, nextJ)) {
          geoms[i] = nextI;
          geoms[j] = nextJ;
          swapped = true;
        } else {
          // Revert swap if it did not uncross the pair
          rail[i].ly = lyI;
          rail[j].ly = lyJ;
        }
      }
    }
    if (!swapped) break;
  }
}

function hideCalloutsOverlay() {
  if (dom.calloutLayer) dom.calloutLayer.hidden = true;
  if (dom.calloutSvg) {
    dom.calloutSvg.setAttribute('hidden', '');
    dom.calloutSvg.replaceChildren();
  }
  visibleCalloutIds = [];
}

function selectCalloutEntries(entries, budget) {
  if (entries.length <= budget) {
    return entries;
  }
  const picked = [];
  const seen = new Set();
  const addEntry = (entry) => {
    if (!entry || seen.has(entry.solid.id) || picked.length >= budget) return;
    seen.add(entry.solid.id);
    picked.push(entry);
  };

  // Always include the currently selected solid first
  addEntry(entries.find((e) => e.solid.id === state.selectedSolidId));

  // Include one primary representative per group so every architectural layer stays labelled
  const groupBuckets = new Map();
  for (const entry of entries) {
    const gid = entry.solid.groupId;
    if (!groupBuckets.has(gid)) groupBuckets.set(gid, []);
    groupBuckets.get(gid).push(entry);
  }
  const sortedGroups = [...(state.scene?.groups || [])].sort((a, b) => (a.order || 0) - (b.order || 0));
  for (const grp of sortedGroups) {
    const bucket = groupBuckets.get(grp.id) || [];
    const primary = bucket.find((e) => e.solid.role === 'core')
      || bucket.find((e) => e.solid.role === 'layer')
      || bucket.find((e) => e.solid.role === 'shell')
      || bucket[0];
    addEntry(primary);
  }

  // Fill remaining budget prioritizing cores, unverified highlights, layers, then shells
  const roleRank = { core: 0, layer: 1, connector: 2, shell: 3 };
  const remaining = entries
    .filter((e) => !seen.has(e.solid.id))
    .sort((a, b) => {
      if (a.solid.evidenceTier === 'unverified' && b.solid.evidenceTier !== 'unverified') return -1;
      if (b.solid.evidenceTier === 'unverified' && a.solid.evidenceTier !== 'unverified') return 1;
      return (roleRank[a.solid.role] ?? 4) - (roleRank[b.solid.role] ?? 4);
    });
  for (const entry of remaining) {
    addEntry(entry);
  }
  return picked;
}

function relaxRailPositions(items, topSafeY, bottomSafeY, minGap) {
  if (items.length === 0) return;
  items.sort((a, b) => a.ay - b.ay);

  // Forward pass: push overlapping labels downward
  for (let i = 0; i < items.length; i++) {
    const targetY = clamp(items[i].ay, topSafeY, bottomSafeY);
    if (i === 0) {
      items[i].ly = targetY;
    } else {
      items[i].ly = Math.max(targetY, items[i - 1].ly + minGap);
    }
  }

  // Backward pass: pull stack back inside bottomSafeY while preserving spacing
  const lastIdx = items.length - 1;
  if (items[lastIdx].ly > bottomSafeY) {
    items[lastIdx].ly = bottomSafeY;
    for (let i = lastIdx - 1; i >= 0; i--) {
      items[i].ly = Math.min(items[i].ly, items[i + 1].ly - minGap);
    }
  }

  // Final clamp guard if viewport is extremely short
  if (items[0].ly < topSafeY) {
    items[0].ly = topSafeY;
    for (let i = 1; i < items.length; i++) {
      items[i].ly = Math.min(bottomSafeY, Math.max(items[i].ly, items[i - 1].ly + minGap));
    }
  }
}

function updateCalloutsOverlay() {
  if (!dom.calloutLayer || !dom.calloutSvg) return;

  if (!state.labelsEnabled || !state.scene || solidEntries.length === 0 || !activeCanvas) {
    hideCalloutsOverlay();
    return;
  }

  const canvasRect = activeCanvas.getBoundingClientRect();
  const width = canvasRect.width > 0 ? canvasRect.width : Math.floor(activeCanvas.clientWidth || 0);
  const height = canvasRect.height > 0 ? canvasRect.height : Math.floor(activeCanvas.clientHeight || 0);
  if (width < 160 || height < 140) {
    hideCalloutsOverlay();
    return;
  }

  dom.calloutLayer.hidden = false;
  dom.calloutSvg.removeAttribute('hidden');
  dom.calloutSvg.setAttribute('viewBox', `0 0 ${width} ${height}`);

  const isCompact = width < 580;
  const isFloatingDock = window.innerWidth > 960;
  const railPad = isCompact ? 6 : 14;
  const maxPillWidth = isCompact
    ? Math.min(118, Math.floor(width * 0.30))
    : Math.min(268, Math.floor(width * 0.28));

  if (cachedPillMaxWidth !== maxPillWidth || pillMetricsById.size !== calloutButtonsById.size) {
    measureCalloutPillMetrics(maxPillWidth);
  }

  // Measure safe top/bottom bounds and forbidden anchor rects cleanly away from hint and floating dock
  const frameRect = dom.stageCanvasFrame ? dom.stageCanvasFrame.getBoundingClientRect() : canvasRect;
  const forbiddenAnchorRects = [];
  let topSafeY = isCompact ? 18 : 50;
  let bottomSafeY = height - 20;
  if (isFloatingDock && dom.controlDock && dom.stageCanvasFrame) {
    const dockRect = dom.controlDock.getBoundingClientRect();
    if (dockRect.width > 0 && dockRect.height > 0 && frameRect.height > 0) {
      bottomSafeY = Math.min(height - 20, Math.floor(dockRect.top - frameRect.top) - 20);
      forbiddenAnchorRects.push({
        left: dockRect.left - canvasRect.left - 8,
        right: dockRect.right - canvasRect.left + 8,
        top: dockRect.top - canvasRect.top - 8,
        bottom: dockRect.bottom - canvasRect.top + 8,
      });
    } else {
      bottomSafeY = height - 88;
    }
  }
  const hintEl = dom.stageCanvasFrame ? dom.stageCanvasFrame.querySelector('.viewport-hint') : null;
  if (hintEl) {
    const hintRect = hintEl.getBoundingClientRect();
    if (hintRect.width > 0 && hintRect.height > 0) {
      forbiddenAnchorRects.push({
        left: hintRect.left - canvasRect.left - 6,
        right: hintRect.right - canvasRect.left + 6,
        top: hintRect.top - canvasRect.top - 6,
        bottom: hintRect.bottom - canvasRect.top + 6,
      });
    }
  }
  if (bottomSafeY - topSafeY < 60) {
    topSafeY = 18;
    bottomSafeY = Math.max(80, height - 18);
  }

  const rowGap = isCompact ? 30 : 34;
  const usableHeight = Math.max(rowGap, bottomSafeY - topSafeY);
  const maxPerSide = isCompact
    ? clamp(Math.floor(usableHeight / rowGap), 2, 3)
    : clamp(Math.floor(usableHeight / rowGap) + 1, 3, 9);
  const totalBudget = isCompact ? Math.min(6, maxPerSide * 2) : maxPerSide * 2;

  const allMeshes = getAllPickableMeshes();
  const entryById = new Map(solidEntries.map((e) => [e.solid.id, e]));

  // Pre-filter strictly to solids that have visible unblocked surface geometry inside the camera frustum
  const visibleEntries = [];
  const surfaceCandidatesById = new Map();
  for (const entry of solidEntries) {
    const pts = collectVisibleSurfaceAnchors(entry, width, height, forbiddenAnchorRects);
    if (pts.length > 0) {
      visibleEntries.push(entry);
      surfaceCandidatesById.set(entry.solid.id, pts);
    }
  }

  const chosenEntries = selectCalloutEntries(visibleEntries, totalBudget);
  const chosenSet = new Set(chosenEntries.map((e) => e.solid.id));

  for (const [id, btn] of calloutButtonsById.entries()) {
    if (!chosenSet.has(id)) {
      btn.hidden = true;
    }
  }

  const centerX = width * 0.5;
  const leftCorridorMinX = railPad + maxPillWidth + 8;
  const rightCorridorMaxX = width - railPad - maxPillWidth - 8;
  const hasCentralCorridor = rightCorridorMaxX > leftCorridorMinX + 16;
  const leftMinX = leftCorridorMinX;
  const leftMaxX = hasCentralCorridor ? rightCorridorMaxX : width - 8;
  const rightMinX = hasCentralCorridor ? leftCorridorMinX : 8;
  const rightMaxX = rightCorridorMaxX;
  const projectedItems = [];

  for (const entry of chosenEntries) {
    const pts = surfaceCandidatesById.get(entry.solid.id) || [];
    const leftCandidates = collectRankedSideAnchors(entry, pts, 'left', allMeshes, entryById, leftMinX, leftMaxX);
    const rightCandidates = collectRankedSideAnchors(entry, pts, 'right', allMeshes, entryById, rightMinX, rightMaxX);
    if (leftCandidates.length === 0 && rightCandidates.length === 0) {
      const btn = calloutButtonsById.get(entry.solid.id);
      if (btn) btn.hidden = true;
      continue;
    }

    const refPts = leftCandidates.length > 0 ? leftCandidates : rightCandidates;
    let sumX = 0;
    let sumY = 0;
    for (const p of refPts) {
      sumX += p.x;
      sumY += p.y;
    }
    const cx = sumX / refPts.length;
    const cy = sumY / refPts.length;

    projectedItems.push({
      entry,
      cx,
      cy,
      leftCandidates,
      rightCandidates,
      side: 'right',
      ax: cx,
      ay: cy,
      ly: cy,
    });
  }

  // Assign left vs right rail cleanly with side hysteresis so labels don't jump rails during slider scrubs
  const leftRail = [];
  const rightRail = [];
  const centered = [];
  const centerBand = isCompact ? 14 : 24;
  const hysteresisBand = isCompact ? 22 : 36;

  for (const item of projectedItems) {
    const prevSide = lastCalloutSideById.get(item.entry.solid.id);
    if (item.leftCandidates.length === 0) {
      item.side = 'right';
      rightRail.push(item);
    } else if (item.rightCandidates.length === 0) {
      item.side = 'left';
      leftRail.push(item);
    } else if (prevSide === 'left' && item.cx < centerX + hysteresisBand) {
      item.side = 'left';
      leftRail.push(item);
    } else if (prevSide === 'right' && item.cx > centerX - hysteresisBand) {
      item.side = 'right';
      rightRail.push(item);
    } else if (item.cx < centerX - centerBand) {
      item.side = 'left';
      leftRail.push(item);
    } else if (item.cx > centerX + centerBand) {
      item.side = 'right';
      rightRail.push(item);
    } else {
      centered.push(item);
    }
  }

  centered.sort((a, b) => a.cy - b.cy);
  for (const item of centered) {
    if (rightRail.length <= leftRail.length && rightRail.length < maxPerSide) {
      item.side = 'right';
      rightRail.push(item);
    } else if (leftRail.length < maxPerSide) {
      item.side = 'left';
      leftRail.push(item);
    } else {
      item.side = 'right';
      rightRail.push(item);
    }
  }

  while (rightRail.length > maxPerSide && leftRail.length < maxPerSide) {
    rightRail.sort((a, b) => a.cx - b.cx);
    const movableIdx = rightRail.findIndex((it) => it.leftCandidates.length > 0);
    if (movableIdx < 0) break;
    const [moved] = rightRail.splice(movableIdx, 1);
    moved.side = 'left';
    leftRail.push(moved);
  }
  while (leftRail.length > maxPerSide && rightRail.length < maxPerSide) {
    leftRail.sort((a, b) => b.cx - a.cx);
    const movableIdx = leftRail.findIndex((it) => it.rightCandidates.length > 0);
    if (movableIdx < 0) break;
    const [moved] = leftRail.splice(movableIdx, 1);
    moved.side = 'right';
    rightRail.push(moved);
  }

  const trimRail = (rail, limit) => {
    while (rail.length > limit) {
      const dropIdx = rail.findIndex((item) => item.entry.solid.id !== state.selectedSolidId);
      const removed = rail.splice(dropIdx >= 0 ? dropIdx : rail.length - 1, 1)[0];
      const btn = calloutButtonsById.get(removed.entry.solid.id);
      if (btn) btn.hidden = true;
    }
  };
  trimRail(leftRail, maxPerSide);
  trimRail(rightRail, maxPerSide);

  // Priority ordering (selected solid first, then unverified, then cores/layers/connectors/shells)
  const priorityOf = (item) => {
    if (item.entry.solid.id === state.selectedSolidId) return -10;
    if (item.entry.solid.evidenceTier === 'unverified') return -5;
    const rolePrio = { core: 0, layer: 1, connector: 2, shell: 3 };
    return rolePrio[item.entry.solid.role] ?? 4;
  };

  // Assign mutually separated anchor dots (>= 10px apart) in priority order
  const MIN_ANCHOR_SEP = 10;
  const assignedAnchors = [];
  const allRailItems = [...leftRail, ...rightRail].sort((a, b) => priorityOf(a) - priorityOf(b));
  const findSeparatedCandidate = (cands) => cands.find(
    (pt) => assignedAnchors.every((prev) => Math.hypot(pt.x - prev.x, pt.y - prev.y) >= MIN_ANCHOR_SEP)
  );

  for (const item of allRailItems) {
    const primaryCands = item.side === 'left' ? item.leftCandidates : item.rightCandidates;
    const picked = findSeparatedCandidate(primaryCands);
    if (picked) {
      item.ax = picked.x;
      item.ay = picked.y;
      assignedAnchors.push({ x: picked.x, y: picked.y });
      continue;
    }

    const altSide = item.side === 'left' ? 'right' : 'left';
    const altRail = altSide === 'left' ? leftRail : rightRail;
    const curRail = item.side === 'left' ? leftRail : rightRail;
    const altCands = altSide === 'left' ? item.leftCandidates : item.rightCandidates;
    const altPicked = altRail.length < maxPerSide ? findSeparatedCandidate(altCands) : null;
    if (altPicked) {
      const idx = curRail.indexOf(item);
      if (idx >= 0) curRail.splice(idx, 1);
      item.side = altSide;
      item.ax = altPicked.x;
      item.ay = altPicked.y;
      altRail.push(item);
      assignedAnchors.push({ x: altPicked.x, y: altPicked.y });
      continue;
    }

    const idx = curRail.indexOf(item);
    if (idx >= 0) curRail.splice(idx, 1);
    const btn = calloutButtonsById.get(item.entry.solid.id);
    if (btn) btn.hidden = true;
  }

  // Show chosen pills using cached metrics (zero per-frame DOM reflow thrashing)
  let measuredGap = rowGap;
  let measuredHalfH = isCompact ? 12 : 14;
  for (const item of [...leftRail, ...rightRail]) {
    const btn = calloutButtonsById.get(item.entry.solid.id);
    if (!btn) continue;
    btn.hidden = false;
    btn.style.maxWidth = `${maxPillWidth}px`;
    const { h } = getPillDims(item.entry.solid.id, maxPillWidth, measuredHalfH * 2);
    if (h > 0) {
      measuredGap = Math.max(measuredGap, Math.ceil(h) + 5);
      measuredHalfH = Math.max(measuredHalfH, Math.ceil(h / 2) + 2);
    }
  }

  const effectiveTopY = Math.max(topSafeY, measuredHalfH + 4);
  const effectiveBottomY = Math.min(bottomSafeY, height - measuredHalfH - 4);
  const effectiveMaxPerSide = Math.max(1, Math.floor((effectiveBottomY - effectiveTopY) / measuredGap) + 1);
  trimRail(leftRail, effectiveMaxPerSide);
  trimRail(rightRail, effectiveMaxPerSide);

  relaxRailPositions(leftRail, effectiveTopY, effectiveBottomY, measuredGap);
  relaxRailPositions(rightRail, effectiveTopY, effectiveBottomY, measuredGap);

  // Enforce zero-anchor-under-pill clearance: drop or shift any item whose anchor sits underneath a pill box
  const pillRectOf = (item, pad = 4) => {
    const { w: pw, h: ph } = getPillDims(item.entry.solid.id, maxPillWidth, measuredHalfH * 2);
    const left = item.side === 'left' ? railPad : width - railPad - pw;
    return {
      left: left - pad,
      right: left + pw + pad,
      top: item.ly - ph * 0.5 - pad,
      bottom: item.ly + ph * 0.5 + pad,
    };
  };

  const removeAnchorCollisions = (rail, otherRail) => {
    for (let i = rail.length - 1; i >= 0; i--) {
      const item = rail[i];
      const allNow = [...rail, ...otherRail];
      const hitsAny = allNow.some((other) => pointInsideRect(item.ax, item.ay, pillRectOf(other)));
      if (hitsAny) {
        const altSide = item.side === 'left' ? 'right' : 'left';
        const altCands = altSide === 'left' ? item.leftCandidates : item.rightCandidates;
        const altAnchor = otherRail.length < effectiveMaxPerSide
          ? altCands.find((pt) => (
            allNow.every((other) => other === item || (
              Math.hypot(pt.x - other.ax, pt.y - other.ay) >= MIN_ANCHOR_SEP &&
              !pointInsideRect(pt.x, pt.y, pillRectOf(other))
            ))
          ))
          : null;
        if (altAnchor) {
          rail.splice(i, 1);
          item.side = altSide;
          item.ax = altAnchor.x;
          item.ay = altAnchor.y;
          otherRail.push(item);
          continue;
        }
        rail.splice(i, 1);
        const btn = calloutButtonsById.get(item.entry.solid.id);
        if (btn) btn.hidden = true;
      }
    }
  };

  removeAnchorCollisions(leftRail, rightRail);
  removeAnchorCollisions(rightRail, leftRail);
  relaxRailPositions(leftRail, effectiveTopY, effectiveBottomY, measuredGap);
  relaxRailPositions(rightRail, effectiveTopY, effectiveBottomY, measuredGap);

  // Re-check after final relaxation so no shifted pill covers an anchor dot
  for (const rail of [leftRail, rightRail]) {
    for (let i = rail.length - 1; i >= 0; i--) {
      const item = rail[i];
      const allNow = [...leftRail, ...rightRail];
      const covered = allNow.some((other) => pointInsideRect(item.ax, item.ay, pillRectOf(other)));
      if (covered) {
        rail.splice(i, 1);
        const btn = calloutButtonsById.get(item.entry.solid.id);
        if (btn) btn.hidden = true;
      }
    }
  }

  // Compute shared per-rail vertical routing gutter cleanly between pills and anchors
  const leftMaxPillEdge = leftRail.reduce((mx, it) => {
    const { w: pw } = getPillDims(it.entry.solid.id, maxPillWidth);
    return Math.max(mx, railPad + pw + 2);
  }, railPad + 60);
  const leftMinAnchorX = leftRail.reduce((mn, it) => Math.min(mn, it.ax), width);
  const leftGutterX = leftMinAnchorX > leftMaxPillEdge + 12
    ? leftMaxPillEdge + Math.min(isCompact ? 10 : 18, (leftMinAnchorX - leftMaxPillEdge) * 0.45)
    : leftMaxPillEdge + 6;

  const rightMinPillEdge = rightRail.reduce((mn, it) => {
    const { w: pw } = getPillDims(it.entry.solid.id, maxPillWidth);
    return Math.min(mn, width - railPad - pw - 2);
  }, width - railPad - 60);
  const rightMaxAnchorX = rightRail.reduce((mx, it) => Math.max(mx, it.ax), 0);
  const rightGutterX = rightMaxAnchorX < rightMinPillEdge - 12
    ? rightMinPillEdge - Math.min(isCompact ? 10 : 18, (rightMinPillEdge - rightMaxAnchorX) * 0.45)
    : rightMinPillEdge - 6;

  // Uncross leader lines on each rail via topological slot swaps
  uncrossRailLeaders(leftRail, railPad, maxPillWidth, width, isCompact, leftGutterX);
  uncrossRailLeaders(rightRail, railPad, maxPillWidth, width, isCompact, rightGutterX);

  // Final global sweep: zero crossings, zero overlapping anchor dots, zero leaders through any pill
  const placed = [
    ...leftRail.map((item) => ({
      item,
      geom: computeLeaderGeometry(item, railPad, maxPillWidth, width, isCompact, leftGutterX),
      pillRect: pillRectOf(item, 0.5),
    })),
    ...rightRail.map((item) => ({
      item,
      geom: computeLeaderGeometry(item, railPad, maxPillWidth, width, isCompact, rightGutterX),
      pillRect: pillRectOf(item, 0.5),
    })),
  ];

  placed.sort((a, b) => priorityOf(a.item) - priorityOf(b.item));

  const leaderHitsRect = (geom, rect) => (
    segmentIntersectsRect(geom.a, geom.e, rect) || segmentIntersectsRect(geom.e, geom.p, rect)
  );
  const pointTooCloseToLeader = (pt, geom) => (
    pointToSegmentDistance(pt, geom.a, geom.e) < 4.5 || pointToSegmentDistance(pt, geom.e, geom.p) < 4.5
  );

  const kept = [];
  const hasConflictWithKept = (geom, pillRect) => {
    if (leaderHitsRect(geom, pillRect)) return true;
    return kept.some((existing) => (
      leadersCross(existing.geom, geom) ||
      Math.hypot(existing.geom.a.x - geom.a.x, existing.geom.a.y - geom.a.y) < 9.5 ||
      pointTooCloseToLeader(geom.a, existing.geom) ||
      pointTooCloseToLeader(existing.geom.a, geom) ||
      leaderHitsRect(geom, existing.pillRect) ||
      leaderHitsRect(existing.geom, pillRect)
    ));
  };

  for (const candidate of placed) {
    if (!hasConflictWithKept(candidate.geom, candidate.pillRect)) {
      kept.push(candidate);
      continue;
    }

    // Try alternate valid raycast-winning anchor points on this solid before dropping its callout
    const { item, pillRect } = candidate;
    const gutterX = item.side === 'left' ? leftGutterX : rightGutterX;
    const altPool = item.side === 'left' ? item.leftCandidates : item.rightCandidates;
    const sortedAlts = [...altPool].sort((a, b) => (
      Math.abs(a.y - item.ly) - Math.abs(b.y - item.ly)
    ));
    let rescued = false;
    for (const pt of sortedAlts) {
      if (pt.x === item.ax && pt.y === item.ay) continue;
      const coveredByKept = kept.some((existing) => pointInsideRect(pt.x, pt.y, existing.pillRect))
        || pointInsideRect(pt.x, pt.y, pillRect);
      if (coveredByKept) continue;
      const origAx = item.ax;
      const origAy = item.ay;
      item.ax = pt.x;
      item.ay = pt.y;
      const altGeom = computeLeaderGeometry(item, railPad, maxPillWidth, width, isCompact, gutterX);
      if (!hasConflictWithKept(altGeom, pillRect)) {
        kept.push({ item, geom: altGeom, pillRect });
        rescued = true;
        break;
      }
      item.ax = origAx;
      item.ay = origAy;
    }
    if (!rescued) {
      const btn = calloutButtonsById.get(item.entry.solid.id);
      if (btn) btn.hidden = true;
    }
  }

  const svgNodes = [];
  const nextVisibleIds = [];

  for (const { item, geom } of kept) {
    const { solid } = item.entry;
    const btn = calloutButtonsById.get(solid.id);
    if (!btn) continue;

    const isSelected = solid.id === state.selectedSolidId;
    const isUnverified = solid.evidenceTier === 'unverified';
    btn.classList.toggle('is-selected', isSelected);
    btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
    btn.style.top = `${item.ly.toFixed(1)}px`;

    if (item.side === 'left') {
      btn.style.left = `${railPad}px`;
      btn.style.right = 'auto';
    } else {
      btn.style.right = `${railPad}px`;
      btn.style.left = 'auto';
    }

    const strokeColor = isSelected
      ? '#f97316'
      : (isUnverified ? '#f59e0b' : (isValidHexColor(solid.color) ? solid.color : '#38bdf8'));
    const strokeOpacity = isSelected ? '0.98' : '0.72';
    const strokeWidth = isSelected ? '1.8' : '1.2';

    const polyline = document.createElementNS(SVG_NS, 'polyline');
    polyline.setAttribute('data-solid-id', solid.id);
    polyline.setAttribute(
      'points',
      `${geom.a.x.toFixed(1)},${geom.a.y.toFixed(1)} ${geom.e.x.toFixed(1)},${geom.e.y.toFixed(1)} ${geom.p.x.toFixed(1)},${geom.p.y.toFixed(1)}`
    );
    polyline.setAttribute('fill', 'none');
    polyline.setAttribute('stroke', strokeColor);
    polyline.setAttribute('stroke-width', strokeWidth);
    polyline.setAttribute('stroke-opacity', strokeOpacity);
    polyline.setAttribute('stroke-linecap', 'round');
    polyline.setAttribute('stroke-linejoin', 'round');
    if (isUnverified && !isSelected) {
      polyline.setAttribute('stroke-dasharray', '4 3');
    }

    const anchorDot = document.createElementNS(SVG_NS, 'circle');
    anchorDot.setAttribute('data-solid-id', solid.id);
    anchorDot.setAttribute('data-role', 'anchor');
    anchorDot.setAttribute('cx', geom.a.x.toFixed(1));
    anchorDot.setAttribute('cy', geom.a.y.toFixed(1));
    anchorDot.setAttribute('r', isSelected ? '3.5' : '2.6');
    anchorDot.setAttribute('fill', strokeColor);
    anchorDot.setAttribute('fill-opacity', isSelected ? '1' : '0.88');

    const pillDot = document.createElementNS(SVG_NS, 'circle');
    pillDot.setAttribute('data-solid-id', solid.id);
    pillDot.setAttribute('data-role', 'pill-end');
    pillDot.setAttribute('cx', geom.p.x.toFixed(1));
    pillDot.setAttribute('cy', geom.p.y.toFixed(1));
    pillDot.setAttribute('r', isSelected ? '2.4' : '1.8');
    pillDot.setAttribute('fill', strokeColor);
    pillDot.setAttribute('fill-opacity', strokeOpacity);

    svgNodes.push(polyline, anchorDot, pillDot);
    nextVisibleIds.push(solid.id);
    lastCalloutSideById.set(solid.id, item.side);
  }

  dom.calloutSvg.replaceChildren(...svgNodes);
  visibleCalloutIds = nextVisibleIds;
}

function chooseInitialSolid(scene) {
  const solids = scene?.solids || [];
  if (solids.length === 0) return null;
  const firstCore = solids.find((s) => s.role === 'core');
  if (firstCore) return firstCore.id;
  const firstLayer = solids.find((s) => s.role === 'layer');
  if (firstLayer) return firstLayer.id;
  return solids[0].id;
}

function fitCameraToSafeViewport(resetAngles = false, { expandOnly = false } = {}) {
  if (!state.scene || !activeCanvas) return;
  if (resetAngles) {
    state.userZoomed = false;
    const cam = state.scene.camera || {};
    const az = Number.isFinite(Number(cam.azimuthDeg)) ? Number(cam.azimuthDeg) : 38;
    const el = Number.isFinite(Number(cam.elevationDeg)) ? Number(cam.elevationDeg) : 26;
    state.orbit.azimuth = THREE.MathUtils.degToRad(az);
    state.orbit.elevation = clamp(THREE.MathUtils.degToRad(el), -1.35, 1.35);
  }

  const bounds = getSceneBounds();
  const canvasRect = activeCanvas.getBoundingClientRect();
  const width = Math.max(160, canvasRect.width || activeCanvas.clientWidth || 800);
  const height = Math.max(140, canvasRect.height || activeCanvas.clientHeight || 500);
  const aspect = width / height;
  const isCompact = width < 580;
  const isFloatingDock = window.innerWidth > 960;

  let safeTop = isCompact ? 16 : 48;
  let safeBottom = height - 16;
  const frameRect = dom.stageCanvasFrame ? dom.stageCanvasFrame.getBoundingClientRect() : canvasRect;
  const hintEl = dom.stageCanvasFrame ? dom.stageCanvasFrame.querySelector('.viewport-hint') : null;
  if (hintEl && !isCompact) {
    const hr = hintEl.getBoundingClientRect();
    if (hr.height > 0) {
      safeTop = Math.max(safeTop, Math.ceil(hr.bottom - frameRect.top) + 16);
    }
  }
  if (isFloatingDock && dom.controlDock) {
    const dr = dom.controlDock.getBoundingClientRect();
    if (dr.height > 0) {
      safeBottom = Math.min(safeBottom, Math.floor(dr.top - frameRect.top) - 18);
    } else {
      safeBottom = height - 88;
    }
  }
  if (safeBottom - safeTop < 100) {
    safeTop = 16;
    safeBottom = Math.max(120, height - 16);
  }

  const railPad = isCompact ? 6 : 14;
  const railReserve = isCompact
    ? Math.min(118, Math.floor(width * 0.30))
    : Math.min(256, Math.floor(width * 0.27));
  const safeLeft = railPad + railReserve + 12;
  const safeRight = width - railPad - railReserve - 12;
  const safeW = Math.max(width * 0.24, safeRight - safeLeft);
  const safeH = Math.max(100, safeBottom - safeTop);

  // Compute orthonormal camera axes (right, up, forward-toward-camera) from current orbit angles
  const { azimuth, elevation } = state.orbit;
  const cosEl = Math.cos(elevation);
  const sinEl = Math.sin(elevation);
  const sinAz = Math.sin(azimuth);
  const cosAz = Math.cos(azimuth);
  const camForward = new THREE.Vector3(cosEl * sinAz, sinEl, cosEl * cosAz).normalize();
  const worldUp = new THREE.Vector3(0, 1, 0);
  const camRight = new THREE.Vector3().crossVectors(worldUp, camForward).normalize();
  const camUp = new THREE.Vector3().crossVectors(camForward, camRight).normalize();

  const fovRad = THREE.MathUtils.degToRad(camera?.fov || 42);
  const tanHalfV = Math.tan(fovRad * 0.5);
  const tanHalfH = tanHalfV * aspect;
  const fracH = clamp((safeH / height) * 0.88, 0.35, 0.92);
  const fracW = clamp((safeW / width) * 0.90, 0.22, 0.92);

  // Measure all 8 corners of every active visible piece box to solve exact non-clipping perspective distance
  const rel = new THREE.Vector3();
  let reqDist = 5.5;
  const pieceBoxes = bounds.pieceBoxes.length > 0 ? bounds.pieceBoxes : [bounds.box];
  for (const pb of pieceBoxes) {
    for (const x of [pb.min.x, pb.max.x]) {
      for (const y of [pb.min.y, pb.max.y]) {
        for (const z of [pb.min.z, pb.max.z]) {
          rel.set(x - bounds.center.x, y - bounds.center.y, z - bounds.center.z);
          const rx = Math.abs(rel.dot(camRight));
          const ry = Math.abs(rel.dot(camUp));
          const rz = rel.dot(camForward);
          const dV = rz + ry / (tanHalfV * fracH);
          const dH = rz + rx / (tanHalfH * fracW);
          if (dV > reqDist) reqDist = dV;
          if (dH > reqDist) reqDist = dH;
        }
      }
    }
  }

  // Compensate vertical screen asymmetry between top hint and floating bottom dock
  const safeMidY = (safeTop + safeBottom) * 0.5;
  const centerShiftYNorm = (safeMidY - height * 0.5) / (height * 0.5);
  const finalDist = clamp(reqDist * 1.04, 5.0, 140);
  if (expandOnly && finalDist <= state.orbit.distance) {
    return;
  }
  const targetOffsetY = centerShiftYNorm * finalDist * tanHalfV;

  state.orbit.distance = finalDist;
  state.orbit.target.copy(bounds.center).addScaledVector(camUp, targetOffsetY);
  updateCameraFromOrbit();
}

function resetCameraForScene(scene) {
  if (!scene) return;
  fitCameraToSafeViewport(true);
  renderFrame();
}

function updateCameraFromOrbit() {
  if (!camera) return;
  const { azimuth, elevation, distance, target } = state.orbit;
  const cosEl = Math.cos(elevation);
  const x = target.x + distance * cosEl * Math.sin(azimuth);
  const y = target.y + distance * Math.sin(elevation);
  const z = target.z + distance * cosEl * Math.cos(azimuth);
  camera.position.set(x, y, z);
  camera.lookAt(target);
  camera.updateMatrixWorld(true);
}

function loadScene(scene) {
  const integrity = validateSceneIntegrity(scene);
  if (!integrity.ok) {
    dom.verificationStatus.classList.add('is-error');
    dom.verificationStatusText.textContent = 'Scene rejected - verification failed';
    showBanner(`Rejected invalid CutawayScene: ${integrity.error}`, 'error');
    return false;
  }

  state.scene = scene;
  const mappedPreset = PRESET_SCENE_ID_MAP[scene.id] || null;
  syncPresetButtonsUI(mappedPreset);

  // Update header, page title, and status metadata strictly via textContent
  const sceneTitle = scene.title || 'Untitled Cutaway';
  dom.sceneTitle.textContent = sceneTitle;
  dom.sceneSubtitle.textContent = scene.subtitle || '';
  document.title = `${sceneTitle} | OpenCutaway`;

  const modeLabel = String(scene.mode || 'scene').toUpperCase();
  dom.stageTelemetry.textContent = `${modeLabel} - ${scene.solids.length} SOLIDS`;
  dom.receiptCredits.textContent = formatCreditLabel(scene);

  dom.verificationStatus.classList.remove('is-experimental', 'is-error');
  const hasExperimental = scene.solids.some((s) => s.evidenceTier === 'experimental');
  if (hasExperimental && !scene.solids.some((s) => s.evidenceTier === 'verified')) {
    dom.verificationStatus.classList.add('is-experimental');
  }
  dom.verificationStatusText.textContent = scene.verificationBadge || 'Verified primary source';
  dom.verificationStatus.title = scene.verificationBadge || 'Verified primary source';

  // Configure clipping plane
  const planeSpec = scene.cutawayPlane || { normal: [0, 0, -1], constant: 0.15 };
  const nArr = Array.isArray(planeSpec.normal) && planeSpec.normal.length === 3
    ? planeSpec.normal
    : [0, 0, -1];
  const normalVec = new THREE.Vector3(
    Number(nArr[0]) || 0,
    Number(nArr[1]) || 0,
    Number(nArr[2]) || 0
  );
  if (normalVec.lengthSq() < 1e-6) normalVec.set(0, 0, -1);
  normalVec.normalize();
  const constant = Number.isFinite(Number(planeSpec.constant)) ? Number(planeSpec.constant) : 0.15;
  clipPlane = new THREE.Plane(normalVec, constant);

  // Build group lookup
  const groupById = new Map();
  for (const group of scene.groups || []) {
    groupById.set(group.id, group);
  }

  // Clear previous 3D meshes
  if (modelRoot) {
    disposeGroup(modelRoot);
  }
  solidEntries = [];

  for (const solid of scene.solids) {
    const group = groupById.get(solid.groupId) || { id: solid.groupId, label: solid.groupId, explodeOffset: [0, 0, 0] };
    const safeHex = isValidHexColor(solid.color) ? solid.color : '#38bdf8';
    const pos = Array.isArray(solid.position) && solid.position.length === 3 ? solid.position : [0, 0, 0];
    const px = Number(pos[0] || 0);
    const py = Number(pos[1] || 0);
    const pz = Number(pos[2] || 0);
    const rot = Array.isArray(solid.rotationDeg) && solid.rotationDeg.length === 3 ? solid.rotationDeg : [0, 0, 0];
    const rx = THREE.MathUtils.degToRad(Number(rot[0]) || 0);
    const ry = THREE.MathUtils.degToRad(Number(rot[1]) || 0);
    const rz = THREE.MathUtils.degToRad(Number(rot[2]) || 0);

    if (state.rendererMode === 'webgl' && modelRoot) {
      const geometry = buildSolidGeometry(solid);
      const baseColor = new THREE.Color(safeHex);
      const opacity = clamp(Number(solid.opacity ?? 0.85), 0.12, 1.0);
      const isTranslucent = opacity < 0.96;
      const isClippable = Boolean(solid.clippable);
      const isUnverified = solid.evidenceTier === 'unverified';
      const baseEmissiveIntensity = solid.role === 'core' ? 0.24 : (solid.role === 'shell' ? 0.08 : 0.13);
      const canSplitShell = solid.role === 'shell' && isClippable && (solid.kind === 'box' || solid.kind === 'ball');

      const baseEdgeColor = isUnverified
        ? new THREE.Color(UNVERIFIED_HEX)
        : baseColor.clone().lerp(new THREE.Color(0xffffff), 0.38);
      const baseEdgeOpacity = isUnverified ? 0.94 : (solid.role === 'shell' ? 0.62 : 0.74);

      let splitResult = null;
      if (canSplitShell) {
        const worldCutNormal = clipPlane.normal.clone().negate().normalize();
        const worldLevel = clipPlane.constant - worldCutNormal.dot(new THREE.Vector3(px, py, pz));
        const invQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)).invert();
        const localCutNormal = worldCutNormal.clone().applyQuaternion(invQuat).normalize();
        const candidate = cutInTwo(THREE, geometry, localCutNormal, worldLevel);
        if (candidate.backGeo && candidate.frontGeo) {
          splitResult = candidate;
        } else {
          if (candidate.backGeo) candidate.backGeo.dispose();
          if (candidate.frontGeo) candidate.frontGeo.dispose();
        }
      }

      if (splitResult) {
        const { backGeo, frontGeo } = splitResult;
        geometry.dispose();

        const material = new THREE.MeshStandardMaterial({
          color: baseColor,
          roughness: 0.28,
          metalness: 0.14,
          transparent: isTranslucent,
          opacity,
          depthWrite: !isTranslucent,
          side: THREE.FrontSide,
          emissive: baseColor.clone(),
          emissiveIntensity: baseEmissiveIntensity,
        });

        const edgeMaterial = isUnverified
          ? new THREE.LineDashedMaterial({
              color: baseEdgeColor.clone(),
              dashSize: 0.28,
              gapSize: 0.18,
              transparent: true,
              opacity: baseEdgeOpacity,
            })
          : new THREE.LineBasicMaterial({
              color: baseEdgeColor.clone(),
              transparent: true,
              opacity: baseEdgeOpacity,
            });

        const makeHalfGroup = (halfGeo) => {
          const worldHolder = new THREE.Group();
          worldHolder.position.set(px, py, pz);
          const rotGroup = new THREE.Group();
          rotGroup.rotation.set(rx, ry, rz);

          const meshHalf = new THREE.Mesh(halfGeo, material);
          meshHalf.userData.solidId = solid.id;
          meshHalf.renderOrder = 3;
          rotGroup.add(meshHalf);

          const edgeHalfGeo = buildEdgeGeometry(solid, halfGeo, true);
          const edgeHalfLines = new THREE.LineSegments(edgeHalfGeo, edgeMaterial);
          if (isUnverified) edgeHalfLines.computeLineDistances();
          edgeHalfLines.renderOrder = 4;
          rotGroup.add(edgeHalfLines);

          worldHolder.add(rotGroup);
          modelRoot.add(worldHolder);
          worldHolder.updateMatrixWorld(true);
          return { worldHolder, meshHalf, edgeHalfLines };
        };

        const back = makeHalfGroup(backGeo);
        const front = makeHalfGroup(frontGeo);
        front.worldHolder.visible = !state.cutawayEnabled;

        const backBaseBox = new THREE.Box3().setFromObject(back.meshHalf);
        const frontBaseBox = new THREE.Box3().setFromObject(front.meshHalf);
        const baseBox = backBaseBox.clone().union(frontBaseBox);

        solidEntries.push({
          solid,
          group,
          isSplitShell: true,
          holder: back.worldHolder,
          backHolder: back.worldHolder,
          frontHolder: front.worldHolder,
          mesh: back.meshHalf,
          meshBack: back.meshHalf,
          meshFront: front.meshHalf,
          material,
          edgeLines: back.edgeHalfLines,
          edgeLinesFront: front.edgeHalfLines,
          edgeMaterial,
          baseColor,
          baseEdgeColor,
          baseEdgeOpacity,
          baseEmissiveIntensity,
          baseBox,
          backBaseBox,
          frontBaseBox,
          worldPos: [px, py, pz],
          screenBounds: null,
        });
      } else {
        const holder = new THREE.Group();
        holder.position.set(px, py, pz);
        holder.rotation.set(rx, ry, rz);

        const material = new THREE.MeshStandardMaterial({
          color: baseColor,
          roughness: solid.role === 'shell' ? 0.28 : 0.36,
          metalness: solid.role === 'core' ? 0.24 : 0.14,
          transparent: isTranslucent,
          opacity,
          depthWrite: !isTranslucent,
          side: (isClippable || solid.kind === 'tube' || isTranslucent) ? THREE.DoubleSide : THREE.FrontSide,
          emissive: baseColor.clone(),
          emissiveIntensity: baseEmissiveIntensity,
          clippingPlanes: (isClippable && state.cutawayEnabled) ? [clipPlane] : [],
          clipShadows: isClippable,
        });

        const mesh = new THREE.Mesh(geometry, material);
        mesh.userData.solidId = solid.id;
        mesh.renderOrder = solid.role === 'core' ? 1 : (isTranslucent ? 3 : 2);
        holder.add(mesh);

        const edgeGeo = buildEdgeGeometry(solid, geometry, false);
        const edgeMaterial = isUnverified
          ? new THREE.LineDashedMaterial({
              color: baseEdgeColor.clone(),
              dashSize: 0.28,
              gapSize: 0.18,
              transparent: true,
              opacity: baseEdgeOpacity,
              clippingPlanes: (isClippable && state.cutawayEnabled) ? [clipPlane] : [],
            })
          : new THREE.LineBasicMaterial({
              color: baseEdgeColor.clone(),
              transparent: true,
              opacity: baseEdgeOpacity,
              clippingPlanes: (isClippable && state.cutawayEnabled) ? [clipPlane] : [],
            });

        const edgeLines = new THREE.LineSegments(edgeGeo, edgeMaterial);
        if (isUnverified) {
          edgeLines.computeLineDistances();
        }
        edgeLines.renderOrder = mesh.renderOrder + 1;
        holder.add(edgeLines);

        modelRoot.add(holder);
        holder.updateMatrixWorld(true);
        const baseBox = new THREE.Box3().setFromObject(mesh);

        solidEntries.push({
          solid,
          group,
          isSplitShell: false,
          holder,
          mesh,
          material,
          edgeLines,
          edgeMaterial,
          baseColor,
          baseEdgeColor,
          baseEdgeOpacity,
          baseEmissiveIntensity,
          baseBox,
          worldPos: [px, py, pz],
          screenBounds: null,
        });
      }
    } else {
      const geo = buildSolidGeometry(solid);
      const tmp = new THREE.Mesh(geo);
      tmp.position.set(px, py, pz);
      tmp.rotation.set(rx, ry, rz);
      tmp.updateMatrixWorld(true);
      const baseBox = new THREE.Box3().setFromObject(tmp);
      geo.dispose();

      solidEntries.push({
        solid,
        group,
        isSplitShell: false,
        holder: null,
        mesh: null,
        material: null,
        edgeLines: null,
        edgeMaterial: null,
        baseColor: new THREE.Color(safeHex),
        baseEdgeColor: new THREE.Color(solid.evidenceTier === 'unverified' ? UNVERIFIED_HEX : safeHex),
        baseEdgeOpacity: 0.85,
        baseEmissiveIntensity: 0.15,
        baseBox,
        worldPos: [px, py, pz],
        screenBounds: null,
      });
    }
  }

  // Run deterministic 4-pass stage explosion solver from exact assembled t = 0 Box3 bounds
  computeExplodePlan(THREE, solidEntries, scene);

  // Sort translucent shells strictly by enclosure depth (inner shells draw before outer glass shells)
  if (state.rendererMode === 'webgl') {
    for (const entry of solidEntries) {
      if (entry.solid.role === 'shell') {
        const order = entry.enclosureDepth === 0 ? 5 : 3;
        if (entry.meshBack) entry.meshBack.renderOrder = order;
        if (entry.meshFront) entry.meshFront.renderOrder = order;
        if (entry.mesh && !entry.isSplitShell) entry.mesh.renderOrder = order;
        if (entry.edgeLines) entry.edgeLines.renderOrder = order + 1;
        if (entry.edgeLinesFront) entry.edgeLinesFront.renderOrder = order + 1;
      }
    }
    buildSceneHelpers(scene);
  }

  buildLayerStrip(scene);
  buildCalloutNodes(scene);
  state.holdView = false;
  updateExplodePositions({ render: false });
  applyCutawayClipping({ render: false });
  fitCameraToSafeViewport(true);

  const initialId = chooseInitialSolid(scene);
  if (initialId) {
    selectSolid(initialId, { render: false });
  }
  renderFrame();
}

function projectPoint2D(wx, wy, wz, width, height) {
  const { azimuth, elevation, distance, target } = state.orbit;
  const rx = wx - target.x;
  const ry = wy - target.y;
  const rz = wz - target.z;

  const cosAz = Math.cos(-azimuth);
  const sinAz = Math.sin(-azimuth);
  const x1 = rx * cosAz - rz * sinAz;
  const z1 = rx * sinAz + rz * cosAz;

  const cosEl = Math.cos(elevation);
  const sinEl = Math.sin(elevation);
  const y2 = ry * cosEl - z1 * sinEl;
  const z2 = ry * sinEl + z1 * cosEl;

  const camDist = Math.max(4, distance);
  const depth = Math.max(1.5, camDist - z2);
  const focal = Math.min(width, height) * 0.92;
  const scale = focal / depth;

  return {
    x: width * 0.5 + x1 * scale,
    y: height * 0.52 - y2 * scale,
    depth: z2,
    scale,
  };
}

function renderCanvas2D() {
  if (!ctx2d || !activeCanvas) return;
  const width = Math.max(1, Math.floor(activeCanvas.clientWidth || activeCanvas.width));
  const height = Math.max(1, Math.floor(activeCanvas.clientHeight || activeCanvas.height));
  ctx2d.clearRect(0, 0, width, height);

  // Subtle floor grid perspective ring
  ctx2d.save();
  ctx2d.strokeStyle = 'rgba(56, 189, 248, 0.16)';
  ctx2d.lineWidth = 1;
  const gridY = getSceneBounds().minY - 0.9;
  for (let i = -4; i <= 4; i++) {
    const a = projectPoint2D(i * 1.4, gridY, -5.6, width, height);
    const b = projectPoint2D(i * 1.4, gridY, 5.6, width, height);
    ctx2d.beginPath();
    ctx2d.moveTo(a.x, a.y);
    ctx2d.lineTo(b.x, b.y);
    ctx2d.stroke();

    const c = projectPoint2D(-5.6, gridY, i * 1.4, width, height);
    const d = projectPoint2D(5.6, gridY, i * 1.4, width, height);
    ctx2d.beginPath();
    ctx2d.moveTo(c.x, c.y);
    ctx2d.lineTo(d.x, d.y);
    ctx2d.stroke();
  }

  // Dashed explode axis
  const axisTop = projectPoint2D(0, getSceneBounds().maxY + 1.4, 0, width, height);
  const axisBot = projectPoint2D(0, gridY, 0, width, height);
  ctx2d.setLineDash([6, 5]);
  ctx2d.strokeStyle = 'rgba(56, 189, 248, 0.45)';
  ctx2d.beginPath();
  ctx2d.moveTo(axisBot.x, axisBot.y);
  ctx2d.lineTo(axisTop.x, axisTop.y);
  ctx2d.stroke();
  ctx2d.setLineDash([]);
  ctx2d.restore();

  // Sort solids back-to-front (cores rendered cleanly inside translucent shells)
  const projected = solidEntries.map((entry) => {
    const p = projectPoint2D(entry.worldPos[0], entry.worldPos[1], entry.worldPos[2], width, height);
    return { entry, p };
  });
  projected.sort((a, b) => a.p.depth - b.p.depth);

  for (const { entry, p } of projected) {
    const { solid } = entry;
    const sx = Math.max(0.2, Number(solid.size?.[0]) || 1);
    const sy = Math.max(0.2, Number(solid.size?.[1]) || 1);
    const sz = Math.max(0.2, Number(solid.size?.[2]) || 1);

    const wPx = Math.max(22, (solid.kind === 'box' ? sx : sx * 1.7) * p.scale * 0.72);
    const hPx = Math.max(18, (solid.kind === 'ring' ? sx * 1.3 : sy) * p.scale * 0.68);
    const isSelected = solid.id === state.selectedSolidId;
    const isUnverified = solid.evidenceTier === 'unverified';
    const safeColor = isValidHexColor(solid.color) ? solid.color : '#38bdf8';
    const isSliced = Boolean(solid.clippable && state.cutawayEnabled);

    entry.screenBounds = {
      x: p.x - wPx * 0.5,
      y: p.y - hPx * 0.5,
      w: wPx,
      h: hPx,
      cx: p.x,
      cy: p.y,
    };

    ctx2d.save();
    ctx2d.globalAlpha = clamp(Number(solid.opacity ?? 0.8), 0.2, 0.96);
    ctx2d.fillStyle = safeColor;
    ctx2d.strokeStyle = isSelected ? '#f97316' : (isUnverified ? '#f59e0b' : '#cbd5e1');
    ctx2d.lineWidth = isSelected ? 3 : 1.5;
    if (isUnverified && !isSelected) {
      ctx2d.setLineDash([6, 4]);
    }

    if (solid.kind === 'ball' || solid.kind === 'ring') {
      ctx2d.beginPath();
      if (isSliced) {
        ctx2d.ellipse(p.x, p.y, wPx * 0.5, hPx * 0.5, 0, Math.PI * 0.15, Math.PI * 1.85);
      } else {
        ctx2d.ellipse(p.x, p.y, wPx * 0.5, hPx * 0.5, 0, 0, Math.PI * 2);
      }
      if (solid.kind === 'ring') {
        ctx2d.lineWidth = Math.max(4, sy * p.scale * 0.35);
        ctx2d.stroke();
      } else {
        ctx2d.fill();
        ctx2d.stroke();
      }
    } else {
      const left = p.x - wPx * 0.5;
      const top = p.y - hPx * 0.5;
      const drawWidth = isSliced ? wPx * 0.72 : wPx;
      ctx2d.beginPath();
      if (typeof ctx2d.roundRect === 'function') {
        ctx2d.roundRect(left, top, drawWidth, hPx, solid.kind === 'cyl' || solid.kind === 'tube' ? 12 : 4);
      } else {
        ctx2d.rect(left, top, drawWidth, hPx);
      }
      ctx2d.fill();
      ctx2d.stroke();
    }

    // Labels are rendered by the unified SVG + DOM CAD callout overlay
    ctx2d.restore();
  }
}

function renderFrame() {
  if (state.rendererMode === 'webgl' && renderer && threeScene && camera) {
    renderer.render(threeScene, camera);
  } else if (state.rendererMode === 'canvas2d') {
    renderCanvas2D();
  }
  updateCalloutsOverlay();
}

function scheduleRender() {
  if (rafPending) return;
  rafPending = true;
  window.requestAnimationFrame(() => {
    rafPending = false;
    renderFrame();
  });
}

function resizeViewport() {
  if (!activeCanvas) return;
  const width = Math.max(1, Math.floor(activeCanvas.clientWidth));
  const height = Math.max(1, Math.floor(activeCanvas.clientHeight));

  if (state.rendererMode === 'webgl' && renderer && camera) {
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  } else {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    activeCanvas.width = Math.floor(width * dpr);
    activeCanvas.height = Math.floor(height * dpr);
    if (ctx2d) {
      ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }
  renderFrame();
}

function pickSolidAtClientPoint(clientX, clientY) {
  if (!activeCanvas || solidEntries.length === 0) return;
  const rect = activeCanvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;

  if (state.rendererMode === 'webgl' && camera) {
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
    const meshes = getAllPickableMeshes();
    const entryById = new Map(solidEntries.map((e) => [e.solid.id, e]));
    const pick = resolvePickWinnerAtNdc(ndcX, ndcY, meshes, entryById);
    if (pick?.winnerId) {
      selectSolid(pick.winnerId, { scrollButtonIntoView: true });
    }
    return;
  }

  // Canvas2D hit testing (top-most matching bounds, preferring cores)
  const localX = clientX - rect.left;
  const localY = clientY - rect.top;
  const hits = solidEntries.filter((entry) => {
    const b = entry.screenBounds;
    return b && localX >= b.x && localX <= b.x + b.w && localY >= b.y && localY <= b.y + b.h;
  });
  if (hits.length === 0) return;
  const preferred = hits.find((entry) => entry.solid.role === 'core') || hits[hits.length - 1];
  selectSolid(preferred.solid.id, { scrollButtonIntoView: true });
}

const boundCanvases = new WeakSet();

function bindCanvasPointerEvents(canvasEl) {
  if (!canvasEl || boundCanvases.has(canvasEl)) return;
  boundCanvases.add(canvasEl);

  let isDragging = false;
  let activePointerId = null;
  let lastX = 0;
  let lastY = 0;
  let totalMoved = 0;

  canvasEl.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    isDragging = true;
    activePointerId = event.pointerId;
    lastX = event.clientX;
    lastY = event.clientY;
    totalMoved = 0;
    try {
      canvasEl.setPointerCapture(event.pointerId);
    } catch {
      // Ignore synthetic events without active pointer capture
    }
  });

  canvasEl.addEventListener('pointermove', (event) => {
    if (!isDragging || event.pointerId !== activePointerId) return;
    const dx = event.clientX - lastX;
    const dy = event.clientY - lastY;
    lastX = event.clientX;
    lastY = event.clientY;
    totalMoved += Math.hypot(dx, dy);

    state.orbit.azimuth -= dx * 0.008;
    state.orbit.elevation = clamp(state.orbit.elevation + dy * 0.007, -1.35, 1.35);
    if (!state.userZoomed && !state.holdView && state.scene) {
      fitCameraToSafeViewport(false);
    } else {
      updateCameraFromOrbit();
    }
    scheduleRender();
  });

  function endDrag(event, allowPick) {
    if (!isDragging || event.pointerId !== activePointerId) return;
    isDragging = false;
    try {
      canvasEl.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore
    }
    activePointerId = null;
    if (allowPick && totalMoved < 6) {
      pickSolidAtClientPoint(event.clientX, event.clientY);
    }
  }

  canvasEl.addEventListener('pointerup', (event) => endDrag(event, true));
  canvasEl.addEventListener('pointercancel', (event) => endDrag(event, false));

  canvasEl.addEventListener('wheel', (event) => {
    event.preventDefault();
    state.userZoomed = true;
    const factor = event.deltaY > 0 ? 1.08 : 0.92;
    state.orbit.distance = clamp(state.orbit.distance * factor, 4.5, 140);
    updateCameraFromOrbit();
    scheduleRender();
  }, { passive: false });
}

function unwrapScenePayload(payload) {
  if (!payload || typeof payload !== 'object') {
    return { scene: null, error: 'Response payload is not a JSON object.' };
  }
  const candidate = payload.scene && typeof payload.scene === 'object' ? payload.scene : payload;
  const integrity = validateSceneIntegrity(candidate);
  if (!integrity.ok) {
    return { scene: null, error: integrity.error };
  }
  return { scene: candidate, error: null };
}

async function fetchPresetScene(presetId) {
  const safeId = encodeURIComponent(presetId);
  const apiUrl = `/api/presets/${safeId}`;
  const staticUrl = `./presets/${safeId}.json`;

  let apiUnavailable = false;
  let apiError = null;

  try {
    const response = await fetch(apiUrl, { headers: { Accept: 'application/json' } });
    if (response.ok) {
      const payload = await response.json();
      const { scene, error } = unwrapScenePayload(payload);
      if (!scene) {
        throw new Error(`Preset failed client integrity check: ${error}`);
      }
      return scene;
    }

    // Explicit API rejections (5xx, 400, 422, or any non-404 status) MUST NOT fall back to raw static JSON
    if (response.status === 404) {
      apiUnavailable = true;
      apiError = new Error(`Preset endpoint returned 404 for "${presetId}".`);
    } else {
      let detail = '';
      try {
        const errPayload = await response.json();
        if (errPayload && typeof errPayload.error === 'string' && errPayload.error.trim()) {
          detail = `: ${errPayload.error.trim()}`;
        }
      } catch {
        // Ignore non-JSON error body
      }
      throw new Error(`Preset validation failed on API (${response.status})${detail}`);
    }
  } catch (err) {
    // Only fall back to static JSON on true network failure (TypeError from fetch) when API host is absent
    if (err instanceof TypeError) {
      apiUnavailable = true;
      apiError = err;
    } else {
      throw err;
    }
  }

  if (!apiUnavailable) {
    throw apiError || new Error(`Could not load preset "${presetId}".`);
  }

  // Static-only fallback (still gated by strict client-side validateSceneIntegrity)
  const staticRes = await fetch(staticUrl, { headers: { Accept: 'application/json' } });
  if (!staticRes.ok) {
    throw new Error(`Could not load preset "${presetId}" (${staticRes.status}).`);
  }
  const staticPayload = await staticRes.json();
  const { scene, error } = unwrapScenePayload(staticPayload);
  if (!scene) {
    throw new Error(`Static preset failed integrity check: ${error}`);
  }
  return scene;
}

async function handlePresetSwitch(presetId) {
  if (activeSubmitController) {
    activeSubmitController.abort();
    activeSubmitController = null;
    state.isSubmitting = false;
    dom.inspectBtn.removeAttribute('aria-disabled');
    dom.inspectBtn.textContent = 'Inspect';
  }
  const token = ++loadRequestToken;
  syncPresetButtonsUI(presetId);
  showBanner('');
  try {
    const scene = await fetchPresetScene(presetId);
    if (token !== loadRequestToken) return;
    loadScene(scene);
  } catch (err) {
    if (token !== loadRequestToken) return;
    syncPresetButtonsUI(state.scene ? PRESET_SCENE_ID_MAP[state.scene.id] || null : null);
    dom.verificationStatus.classList.add('is-error');
    dom.verificationStatusText.textContent = 'Preset load error';
    showBanner(err instanceof Error ? err.message : 'Unable to load preset scene.', 'error');
  }
}

async function handleTargetSubmit(event) {
  event.preventDefault();
  if (state.isSubmitting) return;

  const target = dom.targetInput.value.trim();
  if (!target) {
    showBanner('Enter a public GitHub or docs HTTPS URL, protein (BRCA1, protein:EGFR), or NVDA to inspect.', 'warning');
    dom.targetInput.focus();
    return;
  }

  const normalizedTarget = getNormalizedTargetCandidate(target);
  if (target.length > MAX_TARGET_LENGTH || normalizedTarget.length > MAX_TARGET_LENGTH) {
    const measured = Math.max(target.length, normalizedTarget.length);
    const label = target.length > MAX_TARGET_LENGTH ? 'Target' : 'Normalized target URL';
    showBanner(
      `${label} is ${measured} characters (maximum ${MAX_TARGET_LENGTH}). Shorten the URL or use a canonical path instead of truncating.`,
      'error'
    );
    dom.targetInput.focus();
    return;
  }

  if (activeSubmitController) {
    activeSubmitController.abort();
  }
  const controller = new AbortController();
  activeSubmitController = controller;

  const token = ++loadRequestToken;
  state.isSubmitting = true;
  dom.inspectBtn.setAttribute('aria-disabled', 'true');
  dom.inspectBtn.textContent = 'Inspecting...';
  showBanner(`Inspecting "${target}" against primary sources...`, 'info');

  try {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (sessionFirecrawlKey) {
      headers['X-Firecrawl-Key'] = sessionFirecrawlKey;
    }

    const response = await fetch('/api/cutaway', {
      method: 'POST',
      headers,
      body: JSON.stringify({ target }),
      signal: controller.signal,
    });

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (token !== loadRequestToken) return;

    if (!response.ok) {
      const errorMsg = payload?.error || `Request failed with status ${response.status}.`;
      const detailMsg = payload?.detail ? ` (${payload.detail})` : '';
      const hintMsg = payload?.hint ? ` ${payload.hint}` : '';
      showBanner(`${errorMsg}${detailMsg}${hintMsg}`, response.status === 422 ? 'warning' : 'error');
      return;
    }

    const { scene, error: integrityError } = unwrapScenePayload(payload);
    if (!scene) {
      dom.verificationStatus.classList.add('is-error');
      dom.verificationStatusText.textContent = 'Scene rejected - verification failed';
      showBanner(`Rejected invalid CutawayScene: ${integrityError}`, 'error');
      return;
    }

    showBanner('');
    loadScene(scene);
  } catch (err) {
    if (token !== loadRequestToken || err?.name === 'AbortError') return;
    showBanner(
      err instanceof Error ? `Network error: ${err.message}` : 'Network error while inspecting target.',
      'error'
    );
  } finally {
    if (activeSubmitController === controller) {
      activeSubmitController = null;
    }
    if (token === loadRequestToken) {
      state.isSubmitting = false;
      dom.inspectBtn.removeAttribute('aria-disabled');
      dom.inspectBtn.textContent = 'Inspect';
    }
  }
}

function wireControls() {
  // Preset quick-switch buttons
  for (const btn of dom.presetButtons) {
    btn.addEventListener('click', () => {
      const presetId = btn.dataset.preset;
      if (presetId) {
        handlePresetSwitch(presetId);
      }
    });
  }

  // Target inspection form
  dom.targetForm.addEventListener('submit', handleTargetSubmit);

  // Explode slider with holdView camera freeze while scrubbing (settles cleanly on release)
  dom.explodeSlider.addEventListener('pointerdown', () => {
    state.holdView = true;
  });

  function settleSliderCamera() {
    if (!state.holdView) return;
    state.holdView = false;
    fitCameraToSafeViewport(false);
    renderFrame();
  }
  window.addEventListener('pointerup', settleSliderCamera);
  window.addEventListener('pointercancel', settleSliderCamera);

  dom.explodeSlider.addEventListener('input', () => {
    state.explodePct = syncExplodeSliderUI(dom.explodeSlider.value);
    updateExplodePositions({ render: false });
    scheduleRender();
  });

  dom.explodeSlider.addEventListener('change', () => {
    state.explodePct = syncExplodeSliderUI(dom.explodeSlider.value);
    state.holdView = false;
    updateExplodePositions({ render: false });
    fitCameraToSafeViewport(false);
    renderFrame();
  });

  // Cutaway Plane toggle
  dom.cutawayToggle.addEventListener('click', () => {
    state.cutawayEnabled = !state.cutawayEnabled;
    applyCutawayClipping();
  });

  // 3D CAD Callout Labels toggle
  if (dom.labelsToggle) {
    dom.labelsToggle.addEventListener('click', () => {
      state.labelsEnabled = !state.labelsEnabled;
      syncLabelsButtonUI();
      updateCalloutsOverlay();
    });
  }

  // Reset View
  dom.resetViewBtn.addEventListener('click', () => {
    if (state.scene) {
      resetCameraForScene(state.scene);
    }
  });

  // Optional in-memory Firecrawl API key drawer
  dom.firecrawlKeyInput.addEventListener('input', () => {
    sessionFirecrawlKey = dom.firecrawlKeyInput.value.trim();
    dom.keyStatus.textContent = sessionFirecrawlKey
      ? 'Session fallback key active (in memory only; keyless 0-credit scrape still runs first).'
      : 'Keyless mode active (0 credits for public URLs & UniProt proteins).';
  });

  dom.clearKeyBtn.addEventListener('click', () => {
    sessionFirecrawlKey = '';
    dom.firecrawlKeyInput.value = '';
    dom.keyStatus.textContent = 'Keyless mode active (0 credits for public URLs & UniProt proteins).';
  });

  // Responsive viewport resize handling
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(() => {
      pillMetricsById = new Map();
      cachedPillMaxWidth = 0;
      resizeViewport();
      if (state.scene && !state.holdView) {
        fitCameraToSafeViewport(false);
        renderFrame();
      }
    });
    observer.observe(dom.viewportWrap);
  }
  window.addEventListener('resize', () => {
    pillMetricsById = new Map();
    cachedPillMaxWidth = 0;
    resizeViewport();
    if (state.scene && !state.holdView) {
      fitCameraToSafeViewport(false);
      renderFrame();
    }
  });
}

// Deterministic Playwright verification state hook
Object.defineProperty(window, '__OPENCUTAWAY_STATE__', {
  configurable: true,
  enumerable: true,
  get() {
    const solidWorldPositions = {};
    for (const entry of solidEntries) {
      const [x, y, z] = entry.worldPos || [0, 0, 0];
      solidWorldPositions[entry.solid.id] = [
        Number(x.toFixed(4)),
        Number(y.toFixed(4)),
        Number(z.toFixed(4)),
      ];
    }
    const overlapReport = solidEntries.length > 0
      ? measureActiveOverlaps(THREE, solidEntries, state.cutawayEnabled)
      : { count: 0, pairs: [] };
    let sceneViewportBounds = null;
    if (activeCanvas && solidEntries.length > 0) {
      const rect = activeCanvas.getBoundingClientRect();
      const w = rect.width || activeCanvas.clientWidth || 0;
      const h = rect.height || activeCanvas.clientHeight || 0;
      if (w > 0 && h > 0) {
        const pieceBoxes = getActivePieceBoxes();
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        const corner = new THREE.Vector3();
        for (const pb of pieceBoxes) {
          for (const cx of [pb.min.x, pb.max.x]) {
            for (const cy of [pb.min.y, pb.max.y]) {
              for (const cz of [pb.min.z, pb.max.z]) {
                let sx = NaN;
                let sy = NaN;
                if (state.rendererMode === 'webgl' && camera) {
                  corner.set(cx, cy, cz).project(camera);
                  if (Number.isFinite(corner.x) && Number.isFinite(corner.y)) {
                    sx = (corner.x * 0.5 + 0.5) * w;
                    sy = (-corner.y * 0.5 + 0.5) * h;
                  }
                } else {
                  const p = projectPoint2D(cx, cy, cz, w, h);
                  sx = p.x;
                  sy = p.y;
                }
                if (Number.isFinite(sx) && Number.isFinite(sy)) {
                  if (sx < minX) minX = sx;
                  if (sx > maxX) maxX = sx;
                  if (sy < minY) minY = sy;
                  if (sy > maxY) maxY = sy;
                }
              }
            }
          }
        }
        if (Number.isFinite(minX)) {
          sceneViewportBounds = {
            minX: Number(minX.toFixed(1)),
            maxX: Number(maxX.toFixed(1)),
            minY: Number(minY.toFixed(1)),
            maxY: Number(maxY.toFixed(1)),
            width: Number(w.toFixed(1)),
            height: Number(h.toFixed(1)),
          };
        }
      }
    }
    return {
      sceneId: state.scene ? state.scene.id : null,
      mode: state.scene ? state.scene.mode : null,
      solidCount: solidEntries.length,
      selectedSolidId: state.selectedSolidId,
      explodePct: state.explodePct,
      cutawayEnabled: state.cutawayEnabled,
      labelsEnabled: state.labelsEnabled,
      visibleCalloutCount: visibleCalloutIds.length,
      visibleCalloutIds: [...visibleCalloutIds],
      rendererMode: state.rendererMode,
      holdView: state.holdView,
      orbitDistance: Number(state.orbit.distance.toFixed(3)),
      explodedOverlapCount: overlapReport.count,
      explodedOverlaps: overlapReport.pairs,
      sceneViewportBounds,
      solidWorldPositions,
    };
  },
});

// Boot studio
syncExplodeSliderUI(DEFAULT_EXPLODE_PCT);
syncCutawayButtonUI();
syncLabelsButtonUI();
initRenderer();
wireControls();
handlePresetSwitch(DEFAULT_PRESET_ID);
