#!/usr/bin/env node
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateCutawayScene } from "../src/schema.mjs";
import {
  compileRepoOrUrlScene,
  detectTargetMode,
  isGithubOwnerRepoSlug,
  isSafePublicHttpsUrl,
  scrapeUrlWithFirecrawl,
} from "../src/grounding.mjs";
import { PRESET_CATALOG, resolvePresetAlias } from "../src/worker.mjs";

const PRESETS_DIR = path.resolve(fileURLToPath(new URL("../public/presets", import.meta.url)));
const VALID_PRESET_IDS = new Set(PRESET_CATALOG.map((p) => p.id));
const MAX_TARGET_LENGTH = 300;

function collapseHome(filePath) {
  const home = os.homedir();
  return home && filePath.startsWith(home) ? `~${filePath.slice(home.length)}` : filePath;
}

function formatHelp() {
  return [
    "Usage: opencutaway [target] [--preset firecrawl-repo|nvda|tp53] [--json] [--out <path>]",
    "",
    "Compile a receipt-pinned 3D CutawayScene from a verified preset or live keyless Firecrawl /v2/scrape.",
    "",
    "Flags:",
    "  --preset <id>   Load a bundled verified preset (firecrawl-repo | nvda | tp53)",
    "  --json          Print raw validated CutawayScene JSON to stdout",
    "  --out <path>    Write validated CutawayScene JSON to a file path",
    "  --help, -h      Show this usage reference",
    "",
    "Examples:",
    "  opencutaway https://github.com/firecrawl/firecrawl --json",
    "  opencutaway --preset nvda",
    "  opencutaway --preset tp53 --out ./tp53-scene.json",
  ].join("\n");
}

function formatHomeView() {
  const binPath = collapseHome(fileURLToPath(import.meta.url));
  const lines = [
    `bin: ${binPath}`,
    "description: Compile zero-hallucination 3D exploded cutaways pinned to verified primary sources",
    "",
    `presets[${PRESET_CATALOG.length}]{id,mode,creditCost,target}:`,
    ...PRESET_CATALOG.map((p) => `  ${p.id},${p.mode},${p.creditCost},${p.target}`),
    "",
    "examples:",
    "  opencutaway https://github.com/firecrawl/firecrawl",
    "  opencutaway https://github.com/firecrawl/firecrawl --json",
    "  opencutaway --preset nvda",
    "  opencutaway --preset tp53 --out ./scene.json",
  ];
  return lines.join("\n");
}

function parseArgs(argv) {
  const result = {
    target: "",
    preset: "",
    json: false,
    out: "",
    help: false,
    error: "",
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      result.help = true;
      return result;
    }
    if (arg === "--json") {
      result.json = true;
      continue;
    }
    if (arg === "--preset") {
      const value = argv[i + 1];
      if (!value || value.startsWith("-")) {
        result.error = "--preset requires a value (firecrawl-repo, nvda, or tp53)";
        return result;
      }
      result.preset = value.trim().toLowerCase();
      i += 1;
      continue;
    }
    if (arg.startsWith("--preset=")) {
      result.preset = arg.slice("--preset=".length).trim().toLowerCase();
      if (!result.preset) {
        result.error = "--preset requires a value (firecrawl-repo, nvda, or tp53)";
        return result;
      }
      continue;
    }
    if (arg === "--out") {
      const value = argv[i + 1];
      if (!value || value.startsWith("-")) {
        result.error = "--out requires a destination file path";
        return result;
      }
      result.out = value.trim();
      i += 1;
      continue;
    }
    if (arg.startsWith("--out=")) {
      result.out = arg.slice("--out=".length).trim();
      if (!result.out) {
        result.error = "--out requires a destination file path";
        return result;
      }
      continue;
    }
    if (arg.startsWith("-")) {
      result.error = `Unknown flag "${arg}". Valid flags: --preset, --json, --out, --help`;
      return result;
    }
    if (result.target) {
      result.error = `Unexpected extra argument "${arg}". Provide a single target or use --preset.`;
      return result;
    }
    result.target = arg.trim();
  }

  if (result.preset && !VALID_PRESET_IDS.has(result.preset)) {
    result.error = `Unknown preset "${result.preset}". Valid presets: ${[...VALID_PRESET_IDS].join(", ")}`;
  }

  return result;
}

async function loadLocalPreset(presetId) {
  const filePath = path.join(PRESETS_DIR, `${presetId}.json`);
  let rawText;
  try {
    rawText = await readFile(filePath, "utf8");
  } catch (err) {
    throw new Error(`Unable to read preset file "${presetId}.json" (${err.code || err.message})`);
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error(`Preset file "${presetId}.json" contains invalid JSON`);
  }

  const validated = validateCutawayScene(parsed);
  if (!validated.ok) {
    throw new Error(`Preset "${presetId}" failed schema validation: ${validated.errors.join("; ")}`);
  }
  return validated.scene;
}

function padCell(text, width) {
  const str = String(text || "");
  if (str.length > width) {
    return `${str.slice(0, Math.max(1, width - 3))}...`;
  }
  return str.padEnd(width, " ");
}

function renderTerminalTable(scene, outPath) {
  const rows = scene.solids.map((solid) => {
    const receipt = scene.receipts[solid.receiptId];
    return {
      id: solid.id,
      role: solid.role,
      kind: solid.kind,
      evidence: solid.evidenceTier,
      label: solid.label,
      sourceUrl: receipt?.sourceUrl || "",
    };
  });

  const colWidths = {
    id: Math.min(28, Math.max(4, ...rows.map((r) => r.id.length))),
    role: Math.min(10, Math.max(4, ...rows.map((r) => r.role.length))),
    kind: Math.min(6, Math.max(4, ...rows.map((r) => r.kind.length))),
    evidence: Math.min(12, Math.max(8, ...rows.map((r) => r.evidence.length))),
    label: Math.min(34, Math.max(5, ...rows.map((r) => r.label.length))),
  };

  const header = [
    padCell("ID", colWidths.id),
    padCell("ROLE", colWidths.role),
    padCell("KIND", colWidths.kind),
    padCell("EVIDENCE", colWidths.evidence),
    padCell("LABEL", colWidths.label),
    "SOURCE URL",
  ].join("  ");

  const divider = "-".repeat(Math.min(118, header.length + 24));
  const bodyLines = rows.map((row) =>
    [
      padCell(row.id, colWidths.id),
      padCell(row.role, colWidths.role),
      padCell(row.kind, colWidths.kind),
      padCell(row.evidence, colWidths.evidence),
      padCell(row.label, colWidths.label),
      row.sourceUrl,
    ].join("  "),
  );

  const receiptValues = Object.values(scene.receipts);
  const tierCounts = { verified: 0, experimental: 0, unverified: 0 };
  for (const receipt of receiptValues) {
    if (Object.prototype.hasOwnProperty.call(tierCounts, receipt.evidenceTier)) {
      tierCounts[receipt.evidenceTier] += 1;
    }
  }

  const lines = [
    `OpenCutaway - ${scene.title}`,
    `Mode: ${scene.mode} | Target: ${scene.target} | Credits: ${scene.creditCost}`,
    `Verification: ${scene.verificationBadge}`,
    `Summary: ${scene.groups.length} groups, ${scene.solids.length} solids, ${receiptValues.length} receipts (${tierCounts.verified} verified, ${tierCounts.experimental} experimental, ${tierCounts.unverified} unverified)`,
  ];

  if (outPath) {
    lines.push(`Saved JSON: ${outPath}`);
  }

  lines.push("", header, divider, ...bodyLines, "");
  return lines.join("\n");
}

function printStructuredError(message, help, asJson) {
  if (asJson) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: message, help })}\n`);
  } else {
    process.stdout.write(`error: ${message}\n`);
    if (help) {
      process.stdout.write(`help: ${help}\n`);
    }
  }
}

async function scrapeAndCompileUrl(candidateUrl) {
  if (candidateUrl.length > MAX_TARGET_LENGTH) {
    const err = new Error(`Target URL exceeds maximum allowed length (${MAX_TARGET_LENGTH} chars).`);
    err.exitCode = 2;
    throw err;
  }
  if (!isSafePublicHttpsUrl(candidateUrl)) {
    const err = new Error("Blocked unsafe or invalid URL. Only public https:// URLs are allowed.");
    err.exitCode = 2;
    throw err;
  }
  const scraped = await scrapeUrlWithFirecrawl(candidateUrl, {
    apiKey: process.env.FIRECRAWL_API_KEY || "",
  });
  return compileRepoOrUrlScene({
    url: scraped.url,
    targetUrl: candidateUrl,
    markdown: scraped.markdown,
    observedAt: scraped.observedAt,
    keyless: scraped.keyless,
    creditCost: scraped.creditCost,
  });
}

async function resolveScene(args) {
  if (args.preset) {
    return await loadLocalPreset(args.preset);
  }

  const target = args.target;
  const isExplicitUrl = /^https?:\/\//i.test(target);

  // Explicit URLs always run live keyless/env-keyed Firecrawl /v2/scrape + compiler.
  if (isExplicitUrl) {
    return await scrapeAndCompileUrl(target);
  }

  // Non-URL preset aliases (e.g. firecrawl-repo, nvda, tp53) load verified local presets.
  const aliasId = resolvePresetAlias(target);
  if (aliasId) {
    return await loadLocalPreset(aliasId);
  }

  const mode = detectTargetMode(target);
  if (mode === "repo") {
    const cleanRepo = target
      .replace(/^repo:/i, "")
      .replace(/^(?:www\.)?github\.com\//i, "")
      .replace(/^\/+|\/+$/g, "");
    if (!isGithubOwnerRepoSlug(cleanRepo)) {
      const err = new Error(`Invalid GitHub repository target "${target}".`);
      err.exitCode = 2;
      throw err;
    }
    return await scrapeAndCompileUrl(`https://github.com/${cleanRepo}`);
  }

  if (mode === "url") {
    const candidateUrl = /^[a-z][a-z0-9+.-]*:/i.test(target) ? target : `https://${target}`;
    return await scrapeAndCompileUrl(candidateUrl);
  }

  const err = new Error(
    `Custom ${mode} target "${target}" requires Alexandria structured data (not plain web scraping).`,
  );
  err.exitCode = 1;
  err.help = `Run \`opencutaway --preset nvda\`, \`opencutaway --preset tp53\`, pass any public https:// URL, or specify ticker:${target.toUpperCase()} / protein:${target.toUpperCase()} (or UniProt accession) with the OpenCutaway Agent Skill.`;
  throw err;
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0) {
    process.stdout.write(`${formatHomeView()}\n`);
    return;
  }

  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(`${formatHelp()}\n`);
    return;
  }

  if (args.error) {
    printStructuredError(args.error, "Run `opencutaway --help` for usage.", args.json);
    process.exitCode = 2;
    return;
  }

  if (!args.preset && !args.target) {
    printStructuredError("Missing target or --preset flag.", "Run `opencutaway --help` for usage.", args.json);
    process.exitCode = 2;
    return;
  }

  try {
    const scene = await resolveScene(args);
    const jsonOutput = `${JSON.stringify(scene, null, 2)}\n`;

    if (args.out) {
      const resolvedOut = path.resolve(args.out);
      await mkdir(path.dirname(resolvedOut), { recursive: true });
      await writeFile(resolvedOut, jsonOutput, "utf8");
    }

    if (args.json) {
      process.stdout.write(jsonOutput);
    } else {
      process.stdout.write(renderTerminalTable(scene, args.out ? path.resolve(args.out) : ""));
    }
  } catch (err) {
    const exitCode = Number.isInteger(err?.exitCode) ? err.exitCode : 1;
    const help = err?.help || "Check the target URL or try `opencutaway --preset firecrawl-repo`.";
    printStructuredError(err?.message || "Unexpected error", help, args.json);
    process.exitCode = exitCode;
  }
}

await main();
