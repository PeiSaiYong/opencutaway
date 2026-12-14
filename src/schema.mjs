export const SOLID_KINDS = Object.freeze(["box", "cyl", "ball", "ring", "tube"]);
export const SOLID_ROLES = Object.freeze(["shell", "core", "layer", "connector"]);
export const EVIDENCE_TIERS = Object.freeze(["verified", "experimental", "unverified"]);
export const SCENE_MODES = Object.freeze(["repo", "url", "ticker", "protein"]);

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const ISO_8601_TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const SOLID_KIND_SET = new Set(SOLID_KINDS);
const SOLID_ROLE_SET = new Set(SOLID_ROLES);
const EVIDENCE_TIER_SET = new Set(EVIDENCE_TIERS);
const SCENE_MODE_SET = new Set(SCENE_MODES);
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isSafeKeyString(value) {
  return isNonEmptyString(value) && !FORBIDDEN_KEYS.has(value);
}

function isValidIsoTimestamp(value) {
  if (typeof value !== "string") {
    return false;
  }
  const match = ISO_8601_TIMESTAMP_RE.exec(value);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) {
    return false;
  }
  const maxDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > maxDay) {
    return false;
  }
  return Number.isFinite(Date.parse(value));
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function validateVec3(value, path, min, max, errors, { requireNonZero = false } = {}) {
  if (!Array.isArray(value) || value.length !== 3) {
    errors.push(`${path} must be a 3-element numeric tuple`);
    return null;
  }
  const out = [];
  for (let i = 0; i < 3; i += 1) {
    const num = value[i];
    if (!isFiniteNumber(num)) {
      errors.push(`${path}[${i}] must be a finite number`);
      return null;
    }
    if (num < min || num > max) {
      errors.push(`${path}[${i}] must be within [${min}, ${max}] (got ${num})`);
      return null;
    }
    out.push(num);
  }
  if (requireNonZero && out[0] === 0 && out[1] === 0 && out[2] === 0) {
    errors.push(`${path} must have non-zero magnitude`);
    return null;
  }
  return out;
}

function isValidHttpsUrl(raw) {
  if (typeof raw !== "string" || !raw.startsWith("https://")) {
    return false;
  }
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Validates a CutawayScene payload against the v1.0 contract.
 * Enforces strict geometry bounds, unique IDs, https:// URLs, and 100% receipt grounding.
 *
 * @param {unknown} raw
 * @returns {{ ok: true, scene: object } | { ok: false, errors: string[] }}
 */
export function validateCutawayScene(raw) {
  const errors = [];

  if (!isPlainObject(raw)) {
    return { ok: false, errors: ["Scene must be a JSON object"] };
  }

  if (raw.schemaVersion !== "1.0") {
    errors.push('schemaVersion must equal "1.0"');
  }

  if (!isSafeKeyString(raw.id) || raw.id.length > 100) {
    errors.push("id must be a non-empty safe string (<= 100 chars)");
  }

  if (!SCENE_MODE_SET.has(raw.mode)) {
    errors.push(`mode must be one of: ${SCENE_MODES.join(", ")}`);
  }

  if (!isNonEmptyString(raw.title) || raw.title.length > 100) {
    errors.push("title must be a non-empty string (<= 100 chars)");
  }

  if (!isNonEmptyString(raw.subtitle) || raw.subtitle.length > 200) {
    errors.push("subtitle must be a non-empty string (<= 200 chars)");
  }

  if (!isNonEmptyString(raw.target) || raw.target.length > 300) {
    errors.push("target must be a non-empty string (<= 300 chars)");
  }

  if (!isNonEmptyString(raw.verificationBadge) || raw.verificationBadge.length > 140) {
    errors.push("verificationBadge must be a non-empty string");
  }

  if (!isFiniteNumber(raw.creditCost) || raw.creditCost < 0 || raw.creditCost > 10000) {
    errors.push("creditCost must be a finite number >= 0");
  }

  const explodeAxis = validateVec3(raw.explodeAxis, "explodeAxis", -10, 10, errors, {
    requireNonZero: true,
  });

  let cutawayPlane = null;
  if (!isPlainObject(raw.cutawayPlane)) {
    errors.push("cutawayPlane must be an object");
  } else {
    const normal = validateVec3(raw.cutawayPlane.normal, "cutawayPlane.normal", -10, 10, errors, {
      requireNonZero: true,
    });
    if (!isFiniteNumber(raw.cutawayPlane.constant) || raw.cutawayPlane.constant < -50 || raw.cutawayPlane.constant > 50) {
      errors.push("cutawayPlane.constant must be a finite number in [-50, 50]");
    } else if (normal) {
      cutawayPlane = { normal, constant: raw.cutawayPlane.constant };
    }
  }

  let camera = null;
  if (!isPlainObject(raw.camera)) {
    errors.push("camera must be an object");
  } else {
    const { distance, azimuthDeg, elevationDeg } = raw.camera;
    let camValid = true;
    if (!isFiniteNumber(distance) || distance < 1 || distance > 100) {
      errors.push("camera.distance must be a finite number in [1, 100]");
      camValid = false;
    }
    if (!isFiniteNumber(azimuthDeg) || azimuthDeg < -360 || azimuthDeg > 360) {
      errors.push("camera.azimuthDeg must be a finite number in [-360, 360]");
      camValid = false;
    }
    if (!isFiniteNumber(elevationDeg) || elevationDeg < -89 || elevationDeg > 89) {
      errors.push("camera.elevationDeg must be a finite number in [-89, 89]");
      camValid = false;
    }
    if (camValid) {
      camera = { distance, azimuthDeg, elevationDeg };
    }
  }

  const groupIds = new Set();
  const normalizedGroups = [];
  if (!Array.isArray(raw.groups) || raw.groups.length < 1 || raw.groups.length > 16) {
    errors.push("groups must be an array with 1 to 16 items");
  } else {
    raw.groups.forEach((group, idx) => {
      const prefix = `groups[${idx}]`;
      if (!isPlainObject(group)) {
        errors.push(`${prefix} must be an object`);
        return;
      }
      if (!isSafeKeyString(group.id)) {
        errors.push(`${prefix}.id must be a non-empty safe string (forbidden keys disallowed)`);
      } else if (groupIds.has(group.id)) {
        errors.push(`${prefix}.id "${group.id}" is duplicated`);
      } else {
        groupIds.add(group.id);
      }

      if (!isNonEmptyString(group.label) || group.label.length > 120) {
        errors.push(`${prefix}.label must be a non-empty string`);
      }

      const explodeOffset = validateVec3(group.explodeOffset, `${prefix}.explodeOffset`, -25, 25, errors);

      if (!isFiniteNumber(group.order)) {
        errors.push(`${prefix}.order must be a finite number`);
      }

      if (explodeOffset) {
        normalizedGroups.push({
          id: group.id,
          label: group.label,
          explodeOffset,
          order: group.order,
        });
      }
    });
  }

  const normalizedReceipts = {};
  const receiptKeys = isPlainObject(raw.receipts) ? Object.keys(raw.receipts) : [];
  if (!isPlainObject(raw.receipts) || receiptKeys.length < 1) {
    errors.push("receipts must be a non-empty object keyed by receiptId");
  } else {
    for (const key of receiptKeys) {
      const prefix = `receipts["${key}"]`;
      if (FORBIDDEN_KEYS.has(key)) {
        errors.push(`${prefix} uses a forbidden key name`);
        continue;
      }
      const receipt = raw.receipts[key];
      if (!isPlainObject(receipt)) {
        errors.push(`${prefix} must be an object`);
        continue;
      }
      if (!isSafeKeyString(receipt.id) || receipt.id !== key) {
        errors.push(`${prefix}.id must equal safe key "${key}"`);
      }
      if (!isNonEmptyString(receipt.title)) {
        errors.push(`${prefix}.title must be a non-empty string`);
      }
      if (!isNonEmptyString(receipt.badge)) {
        errors.push(`${prefix}.badge must be a non-empty string`);
      }
      if (!EVIDENCE_TIER_SET.has(receipt.evidenceTier)) {
        errors.push(`${prefix}.evidenceTier must be one of: ${EVIDENCE_TIERS.join(", ")}`);
      }
      if (!isNonEmptyString(receipt.sourceTool)) {
        errors.push(`${prefix}.sourceTool must be a non-empty string`);
      }
      if (!isValidHttpsUrl(receipt.sourceUrl)) {
        errors.push(`${prefix}.sourceUrl must be a valid https:// URL`);
      }
      if (!isNonEmptyString(receipt.sourcePath)) {
        errors.push(`${prefix}.sourcePath must be a non-empty string`);
      }
      if (!isNonEmptyString(receipt.verbatimQuote) || receipt.verbatimQuote.length > 600) {
        errors.push(`${prefix}.verbatimQuote must be a non-empty string (<= 600 chars)`);
      }
      const normalizedMetrics = [];
      if (!Array.isArray(receipt.metrics) || receipt.metrics.length > 8) {
        errors.push(`${prefix}.metrics must be an array with 0 to 8 items`);
      } else {
        receipt.metrics.forEach((metric, mIdx) => {
          if (!isPlainObject(metric) || !isNonEmptyString(metric.label) || !isNonEmptyString(metric.value)) {
            errors.push(`${prefix}.metrics[${mIdx}] must have non-empty string label and value`);
          } else {
            normalizedMetrics.push({
              label: metric.label,
              value: metric.value,
            });
          }
        });
      }
      if (!isValidIsoTimestamp(receipt.observedAt)) {
        errors.push(`${prefix}.observedAt must be a valid ISO-8601 timestamp with timezone`);
      }

      Object.defineProperty(normalizedReceipts, key, {
        value: {
          id: receipt.id,
          title: receipt.title,
          badge: receipt.badge,
          evidenceTier: receipt.evidenceTier,
          sourceTool: receipt.sourceTool,
          sourceUrl: receipt.sourceUrl,
          sourcePath: receipt.sourcePath,
          verbatimQuote: receipt.verbatimQuote,
          metrics: normalizedMetrics,
          observedAt: receipt.observedAt,
        },
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }

  const solidIds = new Set();
  const normalizedSolids = [];
  if (!Array.isArray(raw.solids) || raw.solids.length < 1 || raw.solids.length > 64) {
    errors.push("solids must be an array with 1 to 64 items");
  } else {
    raw.solids.forEach((solid, idx) => {
      const prefix = `solids[${idx}]`;
      if (!isPlainObject(solid)) {
        errors.push(`${prefix} must be an object`);
        return;
      }
      if (!isSafeKeyString(solid.id)) {
        errors.push(`${prefix}.id must be a non-empty safe string (forbidden keys disallowed)`);
      } else if (solidIds.has(solid.id)) {
        errors.push(`${prefix}.id "${solid.id}" is duplicated`);
      } else {
        solidIds.add(solid.id);
      }

      if (!isSafeKeyString(solid.groupId) || !groupIds.has(solid.groupId)) {
        errors.push(`${prefix}.groupId "${solid.groupId}" must reference an existing group`);
      }

      if (!SOLID_KIND_SET.has(solid.kind)) {
        errors.push(`${prefix}.kind must be one of: ${SOLID_KINDS.join(", ")}`);
      }

      if (!isNonEmptyString(solid.label) || solid.label.length > 64) {
        errors.push(`${prefix}.label must be a non-empty string (<= 64 chars)`);
      }

      if (!SOLID_ROLE_SET.has(solid.role)) {
        errors.push(`${prefix}.role must be one of: ${SOLID_ROLES.join(", ")}`);
      }

      if (!EVIDENCE_TIER_SET.has(solid.evidenceTier)) {
        errors.push(`${prefix}.evidenceTier must be one of: ${EVIDENCE_TIERS.join(", ")}`);
      }

      const position = validateVec3(solid.position, `${prefix}.position`, -25, 25, errors);
      const size = validateVec3(solid.size, `${prefix}.size`, 0.08, 20, errors);

      const rotationDeg =
        solid.rotationDeg === undefined
          ? [0, 0, 0]
          : validateVec3(solid.rotationDeg, `${prefix}.rotationDeg`, -360, 360, errors);

      const localExplodeOffset =
        solid.localExplodeOffset === undefined
          ? [0, 0, 0]
          : validateVec3(solid.localExplodeOffset, `${prefix}.localExplodeOffset`, -15, 15, errors);

      if (typeof solid.color !== "string" || !HEX_COLOR_RE.test(solid.color)) {
        errors.push(`${prefix}.color must match #RRGGBB hex format`);
      }

      if (!isFiniteNumber(solid.opacity) || solid.opacity < 0.12 || solid.opacity > 1.0) {
        errors.push(`${prefix}.opacity must be a finite number in [0.12, 1.0]`);
      }

      if (typeof solid.clippable !== "boolean") {
        errors.push(`${prefix}.clippable must be a boolean`);
      }

      if (
        !isSafeKeyString(solid.receiptId) ||
        !isPlainObject(raw.receipts) ||
        !Object.prototype.hasOwnProperty.call(raw.receipts, solid.receiptId)
      ) {
        errors.push(`${prefix}.receiptId "${solid.receiptId}" must exist as a safe key in receipts`);
      } else {
        const linkedReceipt = raw.receipts[solid.receiptId];
        if (
          isPlainObject(linkedReceipt) &&
          EVIDENCE_TIER_SET.has(solid.evidenceTier) &&
          EVIDENCE_TIER_SET.has(linkedReceipt.evidenceTier) &&
          solid.evidenceTier !== linkedReceipt.evidenceTier
        ) {
          errors.push(
            `${prefix}.evidenceTier "${solid.evidenceTier}" must match receipts["${solid.receiptId}"].evidenceTier "${linkedReceipt.evidenceTier}"`,
          );
        }
      }

      if (position && size && rotationDeg && localExplodeOffset) {
        normalizedSolids.push({
          id: solid.id,
          groupId: solid.groupId,
          kind: solid.kind,
          label: solid.label,
          role: solid.role,
          evidenceTier: solid.evidenceTier,
          position,
          size,
          rotationDeg,
          localExplodeOffset,
          color: solid.color,
          opacity: solid.opacity,
          clippable: solid.clippable,
          receiptId: solid.receiptId,
        });
      }
    });
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    scene: {
      schemaVersion: "1.0",
      id: raw.id,
      mode: raw.mode,
      title: raw.title,
      subtitle: raw.subtitle,
      target: raw.target,
      verificationBadge: raw.verificationBadge,
      creditCost: raw.creditCost,
      explodeAxis,
      cutawayPlane,
      camera,
      groups: normalizedGroups,
      solids: normalizedSolids,
      receipts: normalizedReceipts,
    },
  };
}
