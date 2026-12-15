import { validateCutawayScene } from "./schema.mjs";
import {
  compileFiscalSegmentsScene,
  compileProteinScene,
  compileRepoOrUrlScene,
  detectTargetMode,
  fetchGithubRepoMeta,
  fetchUniProtMarkdown,
  isGithubOwnerRepoSlug,
  isSafePublicHttpsUrl,
  scrapeUrlWithFirecrawl,
} from "./grounding.mjs";

const SERVICE_NAME = "opencutaway";
const SERVICE_VERSION = "0.2.0";
const MAX_TARGET_LENGTH = 300;
const MAX_JSON_BODY_BYTES = 8192;
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX_ENTRIES = 64;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_REQUESTS = 20;

export const PRESET_CATALOG = Object.freeze([
  Object.freeze({
    id: "firecrawl-repo",
    title: "firecrawl/firecrawl Architecture",
    mode: "repo",
    target: "https://github.com/firecrawl/firecrawl",
    badge: "Keyless /v2/scrape + Alexandria GitHub",
    creditCost: 0,
    path: "/api/presets/firecrawl-repo",
  }),
  Object.freeze({
    id: "nvda",
    title: "NVIDIA Corporation (NVDA) FY2026 Segments",
    mode: "ticker",
    target: "NVDA",
    badge: "Alexandria Fiscal.ai - Audited FY2026",
    creditCost: 0,
    path: "/api/presets/nvda",
  }),
  Object.freeze({
    id: "tp53",
    title: "TP53 (P04637) Subcellular Cutaway",
    mode: "protein",
    target: "TP53",
    badge: "UniProtKB/Swiss-Prot 2026_04",
    creditCost: 0,
    path: "/api/presets/tp53",
  }),
]);

const PRESET_IDS = new Set(PRESET_CATALOG.map((item) => item.id));

const PRESET_ALIASES = new Map([
  ["firecrawl", "firecrawl-repo"],
  ["firecrawl-repo", "firecrawl-repo"],
  ["firecrawl/firecrawl", "firecrawl-repo"],
  ["github.com/firecrawl/firecrawl", "firecrawl-repo"],
  ["https://github.com/firecrawl/firecrawl", "firecrawl-repo"],
  ["nvda", "nvda"],
  ["nvda-fy2026", "nvda"],
  ["ticker:nvda", "nvda"],
  ["nasdaq:nvda", "nvda"],
  ["nasdaq_nvda", "nvda"],
  ["nvidia", "nvda"],
  ["tp53", "tp53"],
  ["tp53-human", "tp53"],
  ["protein:tp53", "tp53"],
  ["p04637", "tp53"],
  ["p53_human", "tp53"],
  ["p53", "tp53"],
]);

const SECURITY_HEADERS = Object.freeze({
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
});

/**
 * Resolves known preset aliases (case-insensitive) to a canonical preset ID.
 *
 * @param {string} target
 * @returns {"firecrawl-repo" | "nvda" | "tp53" | null}
 */
export function resolvePresetAlias(target) {
  const normalized = String(target || "")
    .trim()
    .toLowerCase()
    .replace(/\/+$/, "");
  return PRESET_ALIASES.get(normalized) || null;
}

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

function withSecurityHeaders(response) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(key)) {
      headers.set(key, value);
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function normalizeUrlCandidate(target, mode) {
  const trimmed = target.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    if (/^repo:/i.test(trimmed)) {
      const slug = trimmed.slice(5).trim().replace(/^\/+|\/+$/g, "");
      if (isGithubOwnerRepoSlug(slug)) {
        return `https://github.com/${slug}`;
      }
      return trimmed;
    }
    return trimmed;
  }

  if (mode === "repo") {
    const cleanRepo = trimmed
      .replace(/^(?:www\.)?github\.com\//i, "")
      .replace(/^\/+|\/+$/g, "");
    if (isGithubOwnerRepoSlug(cleanRepo)) {
      return `https://github.com/${cleanRepo}`;
    }
  }

  if (/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?:\/.*)?$/.test(trimmed)) {
    return `https://${trimmed}`;
  }

  return trimmed;
}

async function readBoundedJson(request) {
  let bytes;
  if (request.body && typeof request.body.getReader === "function") {
    const reader = request.body.getReader();
    const chunks = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
        totalBytes += chunk.byteLength;
        if (totalBytes > MAX_JSON_BODY_BYTES) {
          await reader.cancel().catch(() => {});
          const err = new Error(`Request body exceeds maximum allowed size (${MAX_JSON_BODY_BYTES} bytes)`);
          err.status = 413;
          throw err;
        }
        chunks.push(chunk);
      }
    } finally {
      reader.releaseLock();
    }
    bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  } else {
    const text = await request.text();
    bytes = new TextEncoder().encode(text);
    if (bytes.byteLength > MAX_JSON_BODY_BYTES) {
      const err = new Error(`Request body exceeds maximum allowed size (${MAX_JSON_BODY_BYTES} bytes)`);
      err.status = 413;
      throw err;
    }
  }

  const decoded = new TextDecoder("utf-8").decode(bytes);
  try {
    return JSON.parse(decoded || "{}");
  } catch {
    const err = new Error("Request body must be valid JSON");
    err.status = 400;
    throw err;
  }
}

/**
 * Creates a Cloudflare Worker / Fetch-standard request handler for OpenCutaway.
 *
 * @param {{ fetchImpl?: typeof fetch, loadPreset?: (id: string) => Promise<object|null>, listPresets?: () => Promise<object[]> | object[] }} [deps]
 */
export function createWorkerHandler({ fetchImpl, loadPreset, listPresets } = {}) {
  const responseCache = new Map();
  const rateLedger = new Map();

  function getCachedScene(key) {
    const hit = responseCache.get(key);
    if (!hit) return null;
    if (Date.now() > hit.expiresAt) {
      responseCache.delete(key);
      return null;
    }
    return hit.scene;
  }

  function setCachedScene(key, scene) {
    if (responseCache.size >= CACHE_MAX_ENTRIES) {
      const oldestKey = responseCache.keys().next().value;
      if (oldestKey !== undefined) responseCache.delete(oldestKey);
    }
    responseCache.set(key, { scene, expiresAt: Date.now() + CACHE_TTL_MS });
  }

  function checkIpRateLimit(request) {
    const ip = request.headers.get("cf-connecting-ip")?.trim() || "";
    if (!ip) return true;
    const now = Date.now();
    const recent = (rateLedger.get(ip) || []).filter((ts) => now - ts < RATE_WINDOW_MS);
    if (recent.length >= RATE_MAX_REQUESTS) {
      rateLedger.set(ip, recent);
      return false;
    }
    recent.push(now);
    rateLedger.set(ip, recent);
    if (rateLedger.size > 512) {
      const oldestIp = rateLedger.keys().next().value;
      if (oldestIp !== undefined) rateLedger.delete(oldestIp);
    }
    return true;
  }

  async function resolvePresetData(id, request, env) {
    if (!PRESET_IDS.has(id)) {
      return null;
    }
    if (typeof loadPreset === "function") {
      return await loadPreset(id);
    }
    if (env?.ASSETS && typeof env.ASSETS.fetch === "function") {
      const assetUrl = new URL(`/presets/${id}.json`, request.url);
      const assetResponse = await env.ASSETS.fetch(new Request(assetUrl.toString(), { method: "GET" }));
      if (!assetResponse.ok) {
        return null;
      }
      return await assetResponse.json();
    }
    return null;
  }

  return async function handleRequest(request, env = {}) {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method.toUpperCase();

    if (pathname === "/api/health") {
      if (method !== "GET") {
        return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "GET" });
      }
      return jsonResponse({
        ok: true,
        service: SERVICE_NAME,
        version: SERVICE_VERSION,
      });
    }

    if (pathname === "/api/presets") {
      if (method !== "GET") {
        return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "GET" });
      }
      const presets = typeof listPresets === "function" ? await listPresets() : PRESET_CATALOG;
      return jsonResponse({ presets });
    }

    const presetMatch = pathname.match(/^\/api\/presets\/([a-z0-9-]+)$/i);
    if (presetMatch) {
      if (method !== "GET") {
        return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "GET" });
      }
      const requestedId = presetMatch[1].toLowerCase();
      if (!PRESET_IDS.has(requestedId)) {
        return jsonResponse(
          {
            error: `Unknown preset "${requestedId}"`,
            presets: [...PRESET_IDS],
          },
          404,
        );
      }

      const rawPreset = await resolvePresetData(requestedId, request, env);
      if (!rawPreset) {
        return jsonResponse({ error: `Preset "${requestedId}" is not available` }, 404);
      }

      const validated = validateCutawayScene(rawPreset);
      if (!validated.ok) {
        return jsonResponse(
          {
            error: "Preset failed CutawayScene schema validation",
            details: validated.errors,
          },
          500,
        );
      }

      return jsonResponse(validated.scene);
    }

    if (pathname === "/api/cutaway") {
      if (method !== "POST") {
        return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "POST" });
      }

      let body;
      try {
        body = await readBoundedJson(request);
      } catch (err) {
        return jsonResponse({ error: err.message }, err.status || 400, {
          "Cache-Control": "no-store",
        });
      }

      const target = typeof body?.target === "string" ? body.target.trim() : "";
      if (!target || target.length > MAX_TARGET_LENGTH) {
        return jsonResponse(
          {
            error: `target must be a non-empty string (<= ${MAX_TARGET_LENGTH} chars)`,
          },
          400,
          { "Cache-Control": "no-store" },
        );
      }

      // 1. Compile structured Fiscal.ai payload directly when caller explicitly supplies segmentsPayload (overrides bundled preset alias).
      if (body?.segmentsPayload && typeof body.segmentsPayload === "object") {
        try {
          const fiscalScene = compileFiscalSegmentsScene({
            ticker: target,
            profile: body.profile && typeof body.profile === "object" ? body.profile : {},
            segmentsPayload: body.segmentsPayload,
            creditCost: Number.isFinite(Number(body.creditCost)) ? Number(body.creditCost) : 0,
          });
          return jsonResponse(fiscalScene, 200, { "Cache-Control": "no-store" });
        } catch (err) {
          return jsonResponse(
            {
              error: "Failed to compile structured Fiscal.ai segments payload",
              detail: String(err?.message || "Invalid Fiscal.ai segments payload"),
            },
            err?.status && err.status >= 400 && err.status < 600 ? err.status : 422,
            { "Cache-Control": "no-store" },
          );
        }
      }

      // 2. Check built-in preset alias match (0 external credits; never fall through to paid scrape on asset miss).
      const presetId = resolvePresetAlias(target);
      if (presetId) {
        const rawPreset = await resolvePresetData(presetId, request, env);
        if (!rawPreset) {
          return jsonResponse(
            {
              error: `Bundled preset asset "${presetId}" is unavailable`,
              presetId,
            },
            503,
            { "Cache-Control": "no-store" },
          );
        }
        const validated = validateCutawayScene(rawPreset);
        if (!validated.ok) {
          return jsonResponse(
            { error: "Preset failed CutawayScene schema validation", details: validated.errors },
            500,
            { "Cache-Control": "no-store" },
          );
        }
        return jsonResponse(validated.scene, 200, { "Cache-Control": "no-store" });
      }

      // 3. Route custom targets by detected mode.
      const mode = detectTargetMode(target);
      const activeFetch = fetchImpl || globalThis.fetch;

      if (mode === "protein") {
        const cacheKey = `protein:${target.toLowerCase()}`;
        const cached = getCachedScene(cacheKey);
        if (cached) {
          return jsonResponse(cached, 200, { "Cache-Control": "no-store", "X-OpenCutaway-Cache": "HIT" });
        }
        if (!checkIpRateLimit(request)) {
          return jsonResponse(
            {
              error: "Rate limit exceeded for live upstream cutaways.",
              detail: "Too many live requests from this IP in the last 60 seconds; please wait a moment and retry.",
            },
            429,
            { "Cache-Control": "no-store", "Retry-After": "60" },
          );
        }
        try {
          const fetched = await fetchUniProtMarkdown(target, { fetchImpl: activeFetch });
          const scene = compileProteinScene({
            protein: fetched.protein,
            uniprotMarkdown: fetched.uniprotMarkdown,
            rawEntries: fetched.rawEntries,
            releaseTag: fetched.releaseTag,
            sourceTool: "uniprot:rest-api",
            observedAt: fetched.observedAt,
            creditCost: 0,
          });
          setCachedScene(cacheKey, scene);
          return jsonResponse(scene, 200, { "Cache-Control": "no-store" });
        } catch (err) {
          const status = err?.status && err.status >= 400 && err.status < 600 ? err.status : 502;
          return jsonResponse(
            {
              error: `Failed to fetch live UniProtKB/Swiss-Prot entry for "${target}"`,
              detail: String(err?.message || "UniProtKB lookup failed"),
            },
            status,
            { "Cache-Control": "no-store" },
          );
        }
      }

      if (mode === "ticker") {
        const isBareAlpha = /^[A-Za-z]{1,6}$/.test(target);
        return jsonResponse(
          {
            error: "Live company segment cutaways beyond bundled NVDA require structured Fiscal.ai data (not plain HTML scraping).",
            mode,
            target,
            hint: isBareAlpha
              ? `Looking for a human protein (e.g. EGFR)? Prefix protein:${target.toUpperCase()} or enter its UniProt accession (e.g. P00533) for instant 0-credit live UniProt cutaways. For public companies, pass Fiscal.ai segmentsPayload JSON via the OpenCutaway Agent Skill or try the NVDA FY26 preset.`
              : "Pass Fiscal.ai segmentsPayload JSON to POST /api/cutaway (or `opencutaway --fiscal-json`) via the OpenCutaway Agent Skill, try the NVDA FY26 preset, or paste any public https:// GitHub or docs URL.",
            presets: [...PRESET_IDS],
          },
          422,
          { "Cache-Control": "no-store" },
        );
      }

      const candidateUrl = normalizeUrlCandidate(target, mode);
      if (candidateUrl.length > MAX_TARGET_LENGTH) {
        return jsonResponse(
          {
            error: `Normalized target URL exceeds maximum allowed length (${MAX_TARGET_LENGTH} chars).`,
          },
          400,
          { "Cache-Control": "no-store" },
        );
      }
      if (!isSafePublicHttpsUrl(candidateUrl)) {
        return jsonResponse(
          {
            error: "Blocked unsafe or invalid URL. Only public https:// URLs are allowed.",
          },
          400,
          { "Cache-Control": "no-store" },
        );
      }

      // Forward optional caller-supplied key transiently ONLY as fallback if keyless /v2/scrape hits rate limits (never burn credits needlessly).
      const transientKey = request.headers.get("x-firecrawl-key")?.trim() || "";
      const cacheKey = `url:${candidateUrl}`;
      const cached = getCachedScene(cacheKey);
      if (cached) {
        return jsonResponse(cached, 200, { "Cache-Control": "no-store", "X-OpenCutaway-Cache": "HIT" });
      }
      if (!checkIpRateLimit(request)) {
        return jsonResponse(
          {
            error: "Rate limit exceeded for live upstream cutaways.",
            detail: "Too many live scrapes from this IP in 60 seconds. Please wait briefly before retrying.",
          },
          429,
          { "Cache-Control": "no-store", "Retry-After": "60" },
        );
      }

      try {
        let scraped;
        try {
          scraped = await scrapeUrlWithFirecrawl(candidateUrl, {
            apiKey: "",
            fetchImpl: activeFetch,
          });
        } catch (keylessErr) {
          // Only fall back to caller's paid key when keyless hits HTTP 429 rate limiting (never on 403 policy denials)
          const retryableWithKey = Boolean(transientKey && keylessErr?.status === 429);
          if (!retryableWithKey) throw keylessErr;
          scraped = await scrapeUrlWithFirecrawl(candidateUrl, {
            apiKey: transientKey,
            fetchImpl: activeFetch,
          });
        }

        // Best-effort public GitHub REST API telemetry for root repo URLs (identical behavior for global and injected fetch)
        let repoMeta = null;
        if (mode === "repo") {
          try {
            const parsed = new URL(scraped.url);
            const parts = parsed.pathname.split("/").filter(Boolean);
            if (parts.length === 2) {
              repoMeta = await fetchGithubRepoMeta(`${parts[0]}/${parts[1]}`, { fetchImpl: activeFetch });
            }
          } catch {
            repoMeta = null;
          }
        }

        const scene = compileRepoOrUrlScene({
          url: scraped.url,
          targetUrl: candidateUrl,
          markdown: scraped.markdown,
          repoMeta,
          observedAt: scraped.observedAt,
          keyless: scraped.keyless,
          creditCost: scraped.creditCost,
        });
        if (scraped.keyless) {
          setCachedScene(cacheKey, scene);
        }
        return jsonResponse(scene, 200, { "Cache-Control": "no-store" });
      } catch (err) {
        const status = err?.status && err.status >= 400 && err.status < 600 ? err.status : 502;
        const rawDetail = String(err?.message || "Upstream scrape failed");
        const safeDetail = transientKey ? rawDetail.replaceAll(transientKey, "[redacted]") : rawDetail;
        return jsonResponse(
          {
            error: "Failed to scrape and compile target URL",
            detail: safeDetail,
          },
          status,
          { "Cache-Control": "no-store" },
        );
      }
    }

    if (pathname.startsWith("/api/")) {
      return jsonResponse({ error: "API route not found" }, 404);
    }

    if (env?.ASSETS && typeof env.ASSETS.fetch === "function") {
      const assetResponse = await env.ASSETS.fetch(request);
      return withSecurityHeaders(assetResponse);
    }

    return jsonResponse({ error: "Static assets binding is not configured" }, 404);
  };
}

const defaultHandler = createWorkerHandler();

export default {
  fetch(request, env, ctx) {
    return defaultHandler(request, env, ctx);
  },
};
