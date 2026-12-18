#!/usr/bin/env node
/**
 * Hydrate taste-skill's binary assets/ pack on demand without committing heavy binaries to Git.
 *
 * Usage:
 *   node scripts/hydrate-assets.mjs [--check] [--json] [--help]
 *
 * Resolution order:
 *   1. Existing <skill>/assets (with all core sentinels at current commit) -> already hydrated (no-op)
 *   2. Local ~/.agents/skills/design-taste-frontend/assets -> symlink in <10ms
 *   3. Cached ~/.cache/agent-kit/taste-skill-assets-<sha12>/assets -> symlink in <10ms
 *   4. Sparse-checkout pinned commit from https://github.com/Leonxlnx/taste-skill.git into cache -> symlink
 */

import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rawArgs = process.argv.slice(2);
if (rawArgs.includes("--help") || rawArgs.includes("-h")) {
  process.stdout.write(
    "Usage: node scripts/hydrate-assets.mjs [--check] [--json]\nHydrate taste-skill's assets/ pack on demand into ~/.cache/agent-kit or link ~/.agents/skills/design-taste-frontend/assets.\n"
  );
  process.exit(0);
}

const REPO_URL = process.env.TASTE_SKILL_REPO_URL || "https://github.com/Leonxlnx/taste-skill.git";
const PINNED_COMMIT = "bada7b70eb0c0f0d59ebfeac5c3022d54646b0eb";
const SUBPATH = "skills/taste-skill/assets";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = path.resolve(SCRIPT_DIR, "..");
const TARGET_ASSETS = path.join(SKILL_DIR, "assets");
const REQUIRED_SENTINELS = [
  path.join("effects", "fx.js"),
  path.join("effects", "pick.js"),
  path.join("layout", "check.mjs"),
  "system.css",
  "starter.html",
];

const args = new Set(rawArgs);
const checkOnly = args.has("--check");
const asJson = args.has("--json");

function emit(obj, exitCode = 0) {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(obj, null, 2)}\n`);
  } else {
    const parts = [`status: ${obj.status}`, `assets: ${obj.assets}`];
    if (obj.source) parts.push(`source: ${obj.source}`);
    if (obj.error) parts.push(`error: ${obj.error}`);
    process.stdout.write(`${parts.join(" | ")}\n`);
  }
  process.exit(exitCode);
}

function hasAllSentinels(dirPath) {
  return REQUIRED_SENTINELS.every((rel) => existsSync(path.join(dirPath, rel)));
}

function hasFreshStampOrUnstamped(parentDir) {
  const stampFile = path.join(parentDir, ".agent-kit-commit");
  if (!existsSync(stampFile)) return true;
  try {
    const stamp = readFileSync(stampFile, "utf8").trim();
    if (/^[0-9a-f]{40}$/i.test(stamp) && stamp.toLowerCase() !== PINNED_COMMIT.toLowerCase()) {
      return false;
    }
  } catch {}
  return true;
}

function isTargetCurrent() {
  if (!hasAllSentinels(TARGET_ASSETS)) return false;
  try {
    const lst = lstatSync(TARGET_ASSETS);
    if (lst.isSymbolicLink()) {
      const target = readlinkSync(TARGET_ASSETS);
      const cacheMatch = target.match(/taste-skill-assets-([0-9a-f]{12})/i);
      if (cacheMatch && cacheMatch[1].toLowerCase() !== PINNED_COMMIT.slice(0, 12).toLowerCase()) {
        return false;
      }
      const resolvedParent = path.dirname(path.resolve(path.dirname(TARGET_ASSETS), target));
      if (!hasFreshStampOrUnstamped(resolvedParent)) return false;
    }
  } catch {}
  return true;
}

function linkAssets(srcDir) {
  let lst = null;
  try {
    lst = lstatSync(TARGET_ASSETS);
  } catch {}
  if (lst) {
    if (lst.isSymbolicLink()) {
      unlinkSync(TARGET_ASSETS);
    } else if (
      lst.isDirectory() &&
      (readdirSync(TARGET_ASSETS).length === 0 || existsSync(path.join(TARGET_ASSETS, ".taste-core-2.6")))
    ) {
      rmSync(TARGET_ASSETS, { recursive: true, force: true });
    } else {
      return {
        ok: false,
        error: "non-empty assets/ directory exists with incomplete asset pack; remove or inspect it first",
      };
    }
  }
  symlinkSync(srcDir, TARGET_ASSETS);
  return { ok: true };
}

if (isTargetCurrent()) {
  emit({ status: "already_hydrated", assets: TARGET_ASSETS, source: "local" }, 0);
}

if (checkOnly) {
  emit(
    {
      status: "missing",
      assets: TARGET_ASSETS,
      error: "Run `node scripts/hydrate-assets.mjs` to hydrate taste-skill assets",
    },
    1
  );
}

const homeDir = os.homedir();
const localExternal = path.join(homeDir, ".agents", "skills", "design-taste-frontend", "assets");
if (hasAllSentinels(localExternal) && hasFreshStampOrUnstamped(path.dirname(localExternal))) {
  const res = linkAssets(localExternal);
  if (!res.ok) emit({ status: "error", assets: TARGET_ASSETS, error: res.error }, 1);
  emit({ status: "hydrated", assets: TARGET_ASSETS, source: localExternal }, 0);
}

const cacheRoot = path.join(homeDir, ".cache", "agent-kit");
const cacheSlot = path.join(cacheRoot, `taste-skill-assets-${PINNED_COMMIT.slice(0, 12)}`);
const cachedAssets = path.join(cacheSlot, "assets");
if (hasAllSentinels(cachedAssets)) {
  const res = linkAssets(cachedAssets);
  if (!res.ok) emit({ status: "error", assets: TARGET_ASSETS, error: res.error }, 1);
  emit({ status: "hydrated", assets: TARGET_ASSETS, source: cachedAssets }, 0);
}

mkdirSync(cacheRoot, { recursive: true });
const tmpDir = mkdtempSync(path.join(cacheRoot, "taste-clone-"));
let finalPayload = null;
let finalExitCode = 1;
try {
  execFileSync(
    "git",
    ["clone", "--filter=blob:none", "--no-checkout", "--sparse", REPO_URL, tmpDir],
    { stdio: ["ignore", "pipe", "pipe"] }
  );
  execFileSync("git", ["-C", tmpDir, "sparse-checkout", "set", SUBPATH], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  execFileSync("git", ["-C", tmpDir, "checkout", PINNED_COMMIT], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const clonedAssets = path.join(tmpDir, SUBPATH);
  if (!hasAllSentinels(clonedAssets)) {
    throw new Error(`Cloned ${REPO_URL} @ ${PINNED_COMMIT} missing required asset files in ${SUBPATH}`);
  }
  mkdirSync(cacheSlot, { recursive: true });
  rmSync(cachedAssets, { recursive: true, force: true });
  renameSync(clonedAssets, cachedAssets);
  const res = linkAssets(cachedAssets);
  if (!res.ok) {
    finalPayload = { status: "error", assets: TARGET_ASSETS, error: res.error };
    finalExitCode = 1;
  } else {
    finalPayload = {
      status: "hydrated",
      assets: TARGET_ASSETS,
      source: `${REPO_URL}@${PINNED_COMMIT.slice(0, 12)}`,
    };
    finalExitCode = 0;
  }
} catch (err) {
  finalPayload = {
    status: "error",
    assets: TARGET_ASSETS,
    error: err?.stderr ? String(err.stderr).trim().split("\n")[0] : String(err?.message || err),
  };
  finalExitCode = 1;
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
emit(finalPayload, finalExitCode);
