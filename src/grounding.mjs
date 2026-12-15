import { validateCutawayScene } from "./schema.mjs";

const FIRECRAWL_SCRAPE_ENDPOINT = "https://api.firecrawl.dev/v2/scrape";

const FORBIDDEN_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".localdomain",
  ".home.arpa",
  ".lan",
  ".corp",
  ".intranet",
];

const FORBIDDEN_EXACT_HOSTS = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
  "instance-data",
]);

const RESERVED_LOCAL_TOKENS = new Set([
  "localhost",
  "metadata",
  "local",
  "internal",
  "intranet",
  "lan",
  "corp",
]);

const DNS_HOSTNAME_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const VALID_TLD_RE = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/;

// GitHub usernames/orgs cannot contain dots, leading/trailing hyphens, or exceed 39 chars.
const GITHUB_OWNER_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/;
const GITHUB_REPO_RE = /^[a-zA-Z0-9._-]{1,100}$/;

const UNIPROT_ACCESSION_RE =
  /^(?:[OPQ][0-9][A-Z0-9]{3}[0-9]|[A-NR-Z][0-9](?:[A-Z][A-Z0-9]{2}[0-9]){1,2})$/i;
const UNIPROT_ENTRY_NAME_RE = /^[A-Za-z0-9]{1,8}_[A-Za-z]{3,5}$/;

const EXPERIMENTAL_GO_CODE_RE = /\b(?:EXP|IDA|IPI|IMP|IGI|IEP|HTP|HDA|HMP|HGI|HEP)\b/;
const NON_EXPERIMENTAL_GO_CODE_RE =
  /(?:,\s*|\b)(?:IEA|ISS|ISO|ISA|ISM|IGC|IBA|IBD|IKR|IRD|RCA|TAS|NAS|IC|ND)(?=\s*,|\s*\[|\s*$)/;
const UNIPROT_SENTINEL_RE =
  /^(?:no statement in this entry\.?|no uniprotkb\/swiss-prot entry matches\b|no entry found\b)/i;

const NON_CURRENCY_FORMAT_RE = /%|percent|ratio|count|unit/i;

const PALETTE = [
  { shell: "#f97316", cores: ["#fb923c", "#38bdf8", "#facc15"] },
  { shell: "#10b981", cores: ["#34d399", "#2dd4bf", "#6ee7b7"] },
  { shell: "#38bdf8", cores: ["#60a5fa", "#818cf8", "#22d3ee"] },
  { shell: "#818cf8", cores: ["#a78bfa", "#c084fc", "#6366f1"] },
  { shell: "#a78bfa", cores: ["#f472b6", "#fb7185", "#c084fc"] },
];

const BOILERPLATE_HEADING_RE =
  /^(?:table of contents|contents|contributing|contributors|license|acknowledg(?:e)?ments|back to top|resources|sponsors|community)$/i;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

function floor3(value) {
  return Math.floor(value * 1000) / 1000;
}

function slugify(value, fallback = "item") {
  const cleaned = String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || fallback;
}

function truncateText(text, maxLen) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) {
    return clean;
  }
  return `${clean.slice(0, Math.max(1, maxLen - 3)).trimEnd()}...`;
}

function stripEmDash(text) {
  return String(text || "").replace(/\u2014/g, " - ").replace(/\u2013/g, "-");
}

function stripMarkdownEmphasis(text) {
  return String(text || "")
    .replace(/\\_/g, "_")
    .replace(/\*\*([^*\n]+?)\*\*/g, "$1")
    .replace(/~~([^~\n]+?)~~/g, "$1")
    .replace(/(?<!\w)__([^_\n]+?)__(?!\w)/g, "$1")
    .replace(/(?<!\w)\*([^*\n]+?)\*(?!\w)/g, "$1")
    .replace(/(?<!\w)_([^_\n]+?)_(?!\w)/g, "$1");
}

function formatNumber(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return String(value ?? "");
  }
  return new Intl.NumberFormat("en-US").format(num);
}

/**
 * Formats a numeric financial figure using its real ISO currency code.
 * Uses "$" for USD and "<CODE> " (e.g. "EUR 689.25M") for non-USD currencies.
 *
 * @param {number} amount
 * @param {string} [currency="USD"]
 */
export function formatCurrency(amount, currency = "USD") {
  const num = Number(amount);
  if (!Number.isFinite(num)) {
    return "N/A";
  }
  const code = String(currency || "USD").trim().toUpperCase() || "USD";
  const prefix = code === "USD" ? "$" : `${code} `;
  const sign = num < 0 ? "-" : "";
  const abs = Math.abs(num);
  if (abs >= 1e12) {
    return `${sign}${prefix}${(abs / 1e12).toFixed(2)}T`;
  }
  if (abs >= 1e9) {
    return `${sign}${prefix}${(abs / 1e9).toFixed(2)}B`;
  }
  if (abs >= 1e6) {
    return `${sign}${prefix}${(abs / 1e6).toFixed(2)}M`;
  }
  if (abs >= 1e3) {
    return `${sign}${prefix}${(abs / 1e3).toFixed(1)}K`;
  }
  return `${sign}${prefix}${abs.toFixed(0)}`;
}

export function formatUsd(amount) {
  return formatCurrency(amount, "USD");
}

function formatSignedPct(ratio) {
  if (!Number.isFinite(ratio)) {
    return "N/A";
  }
  const pct = ratio * 100;
  const sign = pct >= 0 ? "+" : "";
  return `${sign}${pct.toFixed(1)}%`;
}

/**
 * Returns true strictly for valid GitHub "owner/repo" slugs (owner has zero dots).
 * Prevents domain paths like "docs.example.org/guide" from being misclassified as GitHub repos.
 *
 * @param {string} candidate
 */
export function isGithubOwnerRepoSlug(candidate) {
  const parts = String(candidate || "").split("/");
  if (parts.length !== 2) {
    return false;
  }
  const [owner, repo] = parts;
  if (!GITHUB_OWNER_RE.test(owner)) {
    return false;
  }
  if (!GITHUB_REPO_RE.test(repo) || repo === "." || repo === ".." || repo.includes("..")) {
    return false;
  }
  return true;
}

/**
 * Structurally classifies a user target string into one of the four CutawayScene modes.
 * Uses purely structural syntax rules without hardcoded protein symbol allowlists.
 *
 * @param {string} input
 * @returns {"repo" | "url" | "ticker" | "protein"}
 */
export function detectTargetMode(input) {
  const raw = String(input || "").trim();
  if (!raw) {
    return "url";
  }

  if (/^protein:/i.test(raw)) {
    return "protein";
  }
  if (/^ticker:/i.test(raw)) {
    return "ticker";
  }
  if (/^repo:/i.test(raw)) {
    return "repo";
  }

  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      const host = parsed.hostname.toLowerCase();
      const segments = parsed.pathname.split("/").filter(Boolean);
      if (
        (host === "github.com" || host === "www.github.com") &&
        segments.length >= 2 &&
        isGithubOwnerRepoSlug(`${segments[0]}/${segments[1]}`)
      ) {
        return "repo";
      }
    } catch {
      // Fall through to URL classification so SSRF guard catches malformed URLs.
    }
    return "url";
  }

  const ghBareMatch = raw.match(/^(?:www\.)?github\.com\/([^/?#]+)\/([^/?#]+)/i);
  if (ghBareMatch && isGithubOwnerRepoSlug(`${ghBareMatch[1]}/${ghBareMatch[2]}`)) {
    return "repo";
  }

  if (isGithubOwnerRepoSlug(raw)) {
    return "repo";
  }

  if (/^(?:NASDAQ|NYSE|AMEX|LSE|TSX|HKEX|SGX)[:_][A-Z0-9.-]{1,10}$/i.test(raw)) {
    return "ticker";
  }

  if (UNIPROT_ACCESSION_RE.test(raw) || UNIPROT_ENTRY_NAME_RE.test(raw)) {
    return "protein";
  }

  if (/^[A-Za-z]{1,6}[0-9]+[A-Za-z0-9]*$/.test(raw) && raw.length <= 12) {
    return "protein";
  }

  if (/^[A-Za-z]{1,5}\.[A-Za-z]$/.test(raw)) {
    return "ticker";
  }

  const lower = raw.toLowerCase();
  if (/^[A-Za-z]{1,6}$/.test(raw) && !RESERVED_LOCAL_TOKENS.has(lower)) {
    return "ticker";
  }

  return "url";
}

/**
 * Strict SSRF guard permitting only public https:// URLs with non-IP, non-private DNS hostnames.
 *
 * @param {string} rawUrl
 * @returns {boolean}
 */
export function isSafePublicHttpsUrl(rawUrl) {
  if (typeof rawUrl !== "string") {
    return false;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048 || /[\s\x00-\x1f\x7f]/.test(trimmed)) {
    return false;
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== "https:") {
    return false;
  }

  if (parsed.username || parsed.password) {
    return false;
  }

  if (parsed.port !== "" && parsed.port !== "443") {
    return false;
  }

  const rawHost = parsed.hostname.toLowerCase();
  if (!rawHost || rawHost.startsWith("[") || rawHost.includes(":")) {
    return false;
  }

  const host = rawHost.replace(/\.+$/, "");
  if (!host || host !== rawHost) {
    return false;
  }

  if (FORBIDDEN_EXACT_HOSTS.has(host)) {
    return false;
  }

  for (const suffix of FORBIDDEN_HOST_SUFFIXES) {
    if (host.endsWith(suffix)) {
      return false;
    }
  }

  if (/^[0-9.]+$/.test(host)) {
    return false;
  }

  if (!DNS_HOSTNAME_RE.test(host)) {
    return false;
  }

  const labels = host.split(".");
  const tld = labels[labels.length - 1];
  if (!VALID_TLD_RE.test(tld)) {
    return false;
  }

  return true;
}

/**
 * Scrapes a public https:// URL via Firecrawl /v2/scrape.
 * Keyless mode omits Authorization completely so 0-key public scrapes work out of the box.
 * Rejects upstream pages whose scraped metadata.statusCode >= 400 with status 422.
 *
 * @param {string} url
 * @param {{ apiKey?: string, fetchImpl?: typeof fetch, timeoutMs?: number }} [options]
 */
export async function scrapeUrlWithFirecrawl(
  url,
  { apiKey = "", fetchImpl = globalThis.fetch, timeoutMs = 20000 } = {},
) {
  if (!isSafePublicHttpsUrl(url)) {
    const err = new Error("Unsafe or invalid target URL; only public https:// URLs are allowed");
    err.status = 400;
    throw err;
  }

  if (typeof fetchImpl !== "function") {
    throw new Error("No fetch implementation available");
  }

  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  const cleanKey = typeof apiKey === "string" ? apiKey.trim() : "";
  if (cleanKey) {
    headers.Authorization = `Bearer ${cleanKey}`;
  }

  const response = await fetchImpl(FIRECRAWL_SCRAPE_ENDPOINT, {
    method: "POST",
    headers,
    body: JSON.stringify({
      url,
      formats: ["markdown"],
      onlyMainContent: true,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok || payload?.success === false) {
    const detail = payload?.error || payload?.message || `HTTP ${response.status}`;
    const err = new Error(`Firecrawl /v2/scrape failed: ${detail}`);
    err.status = response.status >= 400 ? response.status : 502;
    throw err;
  }

  const data = payload?.data && typeof payload.data === "object" ? payload.data : payload || {};
  const markdown = typeof data.markdown === "string" ? data.markdown : "";
  const metadata = data.metadata && typeof data.metadata === "object" ? data.metadata : {};

  const upstreamStatusCode = Number(metadata.statusCode);
  if (Number.isFinite(upstreamStatusCode) && upstreamStatusCode >= 400) {
    const err = new Error(
      `Target URL returned upstream HTTP ${upstreamStatusCode}; refusing to compile an error page.`,
    );
    err.status = 422;
    throw err;
  }

  const candidateUrl = metadata.sourceURL || metadata.url || url;
  const verifiedUrl = isSafePublicHttpsUrl(candidateUrl) ? candidateUrl : url;
  const rawCredits = Number(metadata.creditsUsed);
  const creditCost = cleanKey
    ? Number.isFinite(rawCredits) && rawCredits >= 0
      ? rawCredits
      : 1
    : 0;

  return {
    url: verifiedUrl,
    markdown,
    metadata,
    keyless: !cleanKey,
    creditCost,
    observedAt: new Date().toISOString(),
  };
}

function stripImagesAndLinks(text) {
  return String(text || "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/!\[[^\]]*\]\[[^\]]*\]/g, "")
    .replace(/\[\s*\]\([^)]*\)/g, "")
    .replace(/\[\s*\]\[[^\]]*\]/g, "")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1")
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1");
}

function cleanHeadingTitle(rawHeading) {
  const stripped = stripImagesAndLinks(rawHeading).replace(/[`#]/g, "");
  return stripEmDash(
    stripMarkdownEmphasis(stripped)
      .replace(/[^\x20-\x7E]/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
}

function cleanMarkdownLine(line) {
  return stripEmDash(
    stripMarkdownEmphasis(stripImagesAndLinks(line))
      .replace(/\s+/g, " ")
      .trim(),
  );
}

function matchFenceOpen(rawLine) {
  // CommonMark: code fences allow at most 0-3 leading spaces (4+ spaces is an indented code block, not a fence)
  const m = String(rawLine || "").match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
  if (!m) return null;
  const ch = m[1][0];
  const len = m[1].length;
  // CommonMark: backtick fence info strings cannot contain backticks
  if (ch === "`" && m[2].includes("`")) return null;
  return { ch, len };
}

function isFenceClose(rawLine, fence) {
  if (!fence) return false;
  const re =
    fence.ch === "`"
      ? new RegExp(`^ {0,3}\`{${fence.len},}\\s*$`)
      : new RegExp(`^ {0,3}~{${fence.len},}\\s*$`);
  return re.test(String(rawLine || ""));
}

function stripFencedCodeBlocks(rawText) {
  const lines = String(rawText || "").split(/\r?\n/);
  const kept = [];
  let fence = null;
  for (const rawLine of lines) {
    if (!fence) {
      const opened = matchFenceOpen(rawLine);
      if (opened) {
        fence = opened;
        continue;
      }
      kept.push(rawLine);
    } else if (isFenceClose(rawLine, fence)) {
      fence = null;
    }
  }
  return kept.join("\n");
}

function extractVerbatimSnippet(rawBody, fallbackText = "") {
  const lines = String(rawBody || "").split(/\r?\n/);
  const prose = [];
  let fence = null;

  for (const rawLine of lines) {
    if (!fence) {
      const opened = matchFenceOpen(rawLine);
      if (opened) {
        fence = opened;
        continue;
      }
    } else {
      if (isFenceClose(rawLine, fence)) {
        fence = null;
      }
      continue;
    }
    const trimmed = rawLine.trim();
    if (!trimmed) {
      continue;
    }
    if (/^\[Permalink:/i.test(trimmed)) {
      continue;
    }
    // Skip markdown link reference definitions like "[logo]: https://example.com/logo.png".
    if (/^\[[^\]]+\]:\s*\S+/.test(trimmed)) {
      continue;
    }
    if (/^(\*\s*){3,}$|^(-+\s*){3,}$|^(_+\s*){3,}$|^\|\s*:?-{2,}:?(?:\s*\|\s*:?-{2,}:?)*\s*\|?$/.test(trimmed)) {
      continue;
    }
    const cleaned = cleanMarkdownLine(trimmed.replace(/^[-*+]\s+/, "").replace(/^>\s*/, ""));
    if (cleaned.length > 0) {
      prose.push(cleaned);
    }
    if (prose.join(" ").length >= 340) {
      break;
    }
  }

  const combined = prose.join(" ").trim() || stripEmDash(String(fallbackText || "").trim());
  return combined ? truncateText(combined, 560) : "";
}

function extractCodeTokens(rawBody) {
  const withoutFences = stripFencedCodeBlocks(rawBody);
  const matches = withoutFences.match(/`([^`\r\n]{2,48})`/g) || [];
  const unique = [];
  for (const token of matches) {
    const clean = token.slice(1, -1).trim();
    if (clean && !unique.includes(clean)) {
      unique.push(clean);
    }
    if (unique.length >= 3) {
      break;
    }
  }
  return unique;
}

function extractBulletSubsections(rawBody, parentLevel, anchorUrl) {
  const lines = String(rawBody || "").split(/\r?\n/);
  const bullets = [];
  let fence = null;

  for (const rawLine of lines) {
    if (!fence) {
      const opened = matchFenceOpen(rawLine);
      if (opened) {
        fence = opened;
        continue;
      }
    } else {
      if (isFenceClose(rawLine, fence)) {
        fence = null;
      }
      continue;
    }
    const bulletMatch = rawLine.match(/^\s{0,2}[-*+]\s+(.+)$/);
    if (!bulletMatch) continue;
    const rawItem = bulletMatch[1].trim();
    if (!rawItem || /^\[Permalink:/i.test(rawItem)) continue;

    const cleanFull = cleanMarkdownLine(rawItem);
    if (cleanFull.length < 18) continue;

    const boldLead = rawItem.match(/^\*\*([^*]{3,56})\*\*/);
    const colonLead = cleanFull.match(/^([^:]{3,48}):\s+/);
    const dashLead = cleanFull.match(/^([^-]{3,48})\s+-\s+/);
    let title = boldLead
      ? cleanHeadingTitle(boldLead[1].replace(/[:\-]+$/, ""))
      : colonLead
        ? cleanHeadingTitle(colonLead[1])
        : dashLead
          ? cleanHeadingTitle(dashLead[1])
          : cleanHeadingTitle(cleanFull.split(/\s+/).slice(0, 5).join(" "));

    if (!title || title.length < 3) continue;
    if (bullets.some((b) => b.title.toLowerCase() === title.toLowerCase())) continue;

    bullets.push({
      level: Math.min(4, (parentLevel || 2) + 1),
      title: truncateText(title, 56),
      snippet: truncateText(cleanFull, 560),
      wordCount: cleanFull.split(/\s+/).filter(Boolean).length,
      tokens: extractCodeTokens(rawItem),
      anchorUrl,
      isBulletCore: true,
    });
    if (bullets.length >= 2) break;
  }

  return bullets.length >= 2 ? bullets : [];
}

function isSameOriginSafeHttps(candidateUrl, baseOrigin) {
  if (!isSafePublicHttpsUrl(candidateUrl)) {
    return false;
  }
  try {
    return new URL(candidateUrl).origin === baseOrigin;
  } catch {
    return false;
  }
}

function parseMarkdownSections(markdown, baseUrl) {
  const baseOrigin = new URL(baseUrl).origin;
  const lines = String(markdown || "").split(/\r?\n/);
  const sections = [];
  let current = {
    level: 1,
    title: "",
    rawLines: [],
    anchorUrl: baseUrl,
  };
  let fence = null;

  for (const line of lines) {
    if (!fence) {
      const opened = matchFenceOpen(line);
      if (opened) {
        fence = opened;
        current.rawLines.push(line);
        continue;
      }
    } else {
      if (isFenceClose(line, fence)) {
        fence = null;
      }
      current.rawLines.push(line);
      continue;
    }
    const trimmed = line.trim();
    const headingMatch = line.match(/^(#{1,4})\s+(.+?)\s*$/);
    if (headingMatch) {
      if (current.title || current.rawLines.length > 0) {
        sections.push(current);
      }
      current = {
        level: headingMatch[1].length,
        title: cleanHeadingTitle(headingMatch[2]),
        rawLines: [],
        anchorUrl: baseUrl,
      };
      continue;
    }
    const permalinkMatch = trimmed.match(/^\[Permalink:[^\]]*\]\((https:\/\/[^)\s]+)\)/i);
    if (permalinkMatch && isSameOriginSafeHttps(permalinkMatch[1], baseOrigin)) {
      current.anchorUrl = permalinkMatch[1];
      continue;
    }
    current.rawLines.push(line);
  }

  if (current.title || current.rawLines.length > 0) {
    sections.push(current);
  }

  const mapped = sections.map((sec) => {
    const rawBody = sec.rawLines.join("\n");
    const snippet = extractVerbatimSnippet(rawBody, "");
    const wordCount = stripFencedCodeBlocks(rawBody)
      .split(/\s+/)
      .filter(Boolean).length;
    return {
      level: sec.level,
      title: sec.title,
      rawBody,
      snippet,
      wordCount,
      tokens: extractCodeTokens(rawBody),
      anchorUrl: isSameOriginSafeHttps(sec.anchorUrl, baseOrigin) ? sec.anchorUrl : baseUrl,
    };
  });

  // Preserve intro-less parent headings (including 1-char real titles like "## R" or "## C") so children keep their true parent
  for (let i = 0; i < mapped.length; i += 1) {
    const sec = mapped[i];
    if (sec.title.length < 1 || sec.snippet.length > 0) continue;
    const childSnippets = [];
    let childWords = 0;
    let firstChildAnchor = "";
    for (let j = i + 1; j < mapped.length; j += 1) {
      if (mapped[j].level <= sec.level) break;
      if (mapped[j].snippet.length > 0) {
        childSnippets.push(mapped[j].snippet);
        childWords += mapped[j].wordCount;
        if (!firstChildAnchor) firstChildAnchor = mapped[j].anchorUrl;
      }
    }
    if (childSnippets.length > 0) {
      sec.snippet = truncateText(childSnippets[0], 560);
      if (sec.wordCount === 0) sec.wordCount = childWords;
      if (sec.anchorUrl === baseUrl && firstChildAnchor) {
        sec.anchorUrl = firstChildAnchor;
      }
    }
  }

  return mapped.filter((sec) => sec.title.length >= 1 && sec.snippet.length > 0);
}

function normalizeRepoMeta(repoMeta) {
  if (!repoMeta || typeof repoMeta !== "object") {
    return null;
  }
  const r = repoMeta.repository && typeof repoMeta.repository === "object" ? repoMeta.repository : repoMeta;
  const fullName = r.full_name || repoMeta.repo || "";
  const license = typeof r.license === "object" && r.license ? r.license.spdx_id || r.license.name : r.license;
  return {
    fullName: fullName ? String(fullName) : "",
    description: r.description ? stripEmDash(String(r.description)) : "",
    stars: Number.isFinite(Number(r.stars)) ? Number(r.stars) : null,
    forks: Number.isFinite(Number(r.forks)) ? Number(r.forks) : null,
    language: r.language ? String(r.language) : "",
    license: license ? String(license) : "",
    pushedAt: r.pushed_at ? String(r.pushed_at) : "",
    homepage: r.homepage && isSafePublicHttpsUrl(r.homepage) ? r.homepage : "",
    topics: Array.isArray(r.topics) ? r.topics.slice(0, 6).map(String) : [],
    source: r.source || repoMeta.source || "",
  };
}

/**
 * Deterministically compiles scraped repo or web page markdown into a receipt-pinned CutawayScene.
 * Refuses to fabricate verified receipts or synthetic heading levels when scraped markdown lacks content.
 *
 * @param {{ url: string, targetUrl?: string, markdown: string, repoMeta?: object, observedAt?: string, keyless?: boolean, creditCost?: number }} params
 */
export function compileRepoOrUrlScene({
  url,
  targetUrl = "",
  markdown = "",
  repoMeta = null,
  observedAt = new Date().toISOString(),
  keyless = true,
  creditCost,
}) {
  if (!isSafePublicHttpsUrl(url)) {
    const err = new Error("compileRepoOrUrlScene requires a safe public https:// URL");
    err.status = 400;
    throw err;
  }

  const parsedUrl = new URL(url);
  const mode = detectTargetMode(url) === "repo" ? "repo" : "url";
  const meta = normalizeRepoMeta(repoMeta);
  const pathParts = parsedUrl.pathname.split("/").filter(Boolean);
  const isRepoReadmeUrl =
    mode === "repo" && (pathParts.length === 2 || /\/readme(?:\.md)?$/i.test(parsedUrl.pathname));
  const repoSlug =
    meta?.fullName ||
    (mode === "repo" && pathParts.length >= 2 ? `${pathParts[0]}/${pathParts[1]}` : parsedUrl.hostname);

  const sections = parseMarkdownSections(markdown, url);

  const fallbackParagraphs = String(markdown || "")
    .split(/\n{2,}/)
    .map((block) => extractVerbatimSnippet(block, ""))
    .filter((text) => text.length > 0);

  if (sections.length === 0 && fallbackParagraphs.length === 0 && !meta?.description) {
    const err = new Error(
      "Scraped page returned empty or unreadable markdown; refusing to emit fabricated receipts.",
    );
    err.status = 422;
    throw err;
  }

  let sceneTarget = url;
  if (typeof targetUrl === "string" && targetUrl.trim().length > 0 && targetUrl.trim().length <= 300) {
    sceneTarget = targetUrl.trim();
  } else if (sceneTarget.length > 300) {
    const compactOriginPath = `${parsedUrl.origin}${parsedUrl.pathname}`;
    sceneTarget = compactOriginPath.length <= 300 ? compactOriginPath : parsedUrl.origin.slice(0, 300);
  }

  const h1 =
    sections.find((sec) => sec.level === 1 && !BOILERPLATE_HEADING_RE.test(sec.title)) ||
    sections.find((sec) => sec.level === 1);
  const sceneTitle = truncateText(
    mode === "repo"
      ? `${repoSlug} Architecture Cutaway`
      : `${h1?.title || parsedUrl.hostname} Cutaway`,
    100,
  );
  const sceneSubtitle = truncateText(
    meta?.description ||
      h1?.snippet ||
      fallbackParagraphs[0] ||
      `Primary source cutaway compiled from ${parsedUrl.hostname}.`,
    200,
  );

  // Build hierarchical groups FIRST on unfiltered sections so H3 children never attach to unrelated prior H2 parents
  // when an intermediate boilerplate H2 (e.g. "## Resources") is filtered out.
  const structuredGroups = [];
  if (sections.length > 0) {
    const nonH1Meaningful = sections.filter(
      (sec) => sec.level > 1 && !BOILERPLATE_HEADING_RE.test(sec.title),
    );
    const skipH1 = nonH1Meaningful.length >= 3;
    const rawGroups = [];
    let i = 0;
    while (i < sections.length) {
      const sec = sections[i];
      if (sec.level === 1 && skipH1) {
        i += 1;
        continue;
      }
      if (sec.level === 2) {
        const directH3 = [];
        const fallbackH4 = [];
        let j = i + 1;
        while (j < sections.length && sections[j].level > 2) {
          if (!BOILERPLATE_HEADING_RE.test(sections[j].title)) {
            if (sections[j].level === 3) {
              directH3.push(sections[j]);
            } else if (sections[j].level === 4) {
              fallbackH4.push(sections[j]);
            }
          }
          j += 1;
        }
        // Prefer direct H3 siblings so nested H4 subheadings never displace genuine H3 children
        const children = (directH3.length > 0 ? directH3 : fallbackH4).slice(0, 2);
        if (children.length === 0 && sec.rawBody) {
          const bulletCores = extractBulletSubsections(sec.rawBody, sec.level, sec.anchorUrl);
          children.push(...bulletCores);
        }
        rawGroups.push({ parent: sec, children });
        i = j;
      } else {
        const bulletCores = sec.rawBody ? extractBulletSubsections(sec.rawBody, sec.level, sec.anchorUrl) : [];
        rawGroups.push({ parent: sec, children: bulletCores });
        i += 1;
      }
    }
    const meaningfulGroups = rawGroups.filter((g) => !BOILERPLATE_HEADING_RE.test(g.parent.title));
    const chosenGroups = meaningfulGroups.length >= 1 ? meaningfulGroups : rawGroups;
    structuredGroups.push(...chosenGroups.slice(0, 5));
  } else {
    // Headingless plain prose document: emit one real layer per verbatim paragraph/excerpt (zero fake H2/H3 depths).
    const units = fallbackParagraphs.length > 0 ? fallbackParagraphs.slice(0, 5) : [meta.description];
    units.forEach((snippet, idx) => {
      structuredGroups.push({
        parent: {
          level: null,
          title: idx === 0 ? `${repoSlug} Overview` : `Excerpt ${idx + 1}`,
          snippet,
          wordCount: snippet.split(/\s+/).filter(Boolean).length,
          tokens: [],
          anchorUrl: url,
        },
        children: [],
      });
    });
  }

  const isGithubRestMeta = Boolean(meta && meta.source === "github-api");
  const isAlexandriaMeta = Boolean(meta && !isGithubRestMeta);
  const hasExplicitCost =
    creditCost !== undefined && Number.isFinite(Number(creditCost)) && Number(creditCost) >= 0;
  const numericCost = hasExplicitCost ? Number(creditCost) : null;
  const isKeyless = Boolean(keyless) && !(numericCost !== null && numericCost > 0 && !isAlexandriaMeta);
  const alexandriaRepoCost = mode === "repo" && isAlexandriaMeta ? 5 : 0;
  const resolvedCreditCost =
    numericCost !== null ? numericCost : (!isKeyless ? 1 : 0) + alexandriaRepoCost;

  const metaBadgeSuffix =
    mode === "repo" && meta ? (isGithubRestMeta ? " + GitHub API" : " + Alexandria GitHub") : "";
  const metaVerifySuffix =
    mode === "repo" && meta ? (isGithubRestMeta ? " + GitHub API" : " + Alexandria") : "";
  const badge = isKeyless
    ? `Live Firecrawl /v2/scrape${metaBadgeSuffix}`
    : `Firecrawl /v2/scrape (API Key)${metaBadgeSuffix}`;
  const verificationBadge = isKeyless
    ? `Keyless /v2/scrape${metaVerifySuffix} - Verified`
    : `Firecrawl /v2/scrape (API Key)${metaVerifySuffix} - Verified`;
  const sourceTool =
    mode === "repo" && meta
      ? isGithubRestMeta
        ? "firecrawl:/v2/scrape+github:rest-api"
        : "firecrawl:/v2/scrape+alexandria:github-com"
      : "firecrawl:/v2/scrape";

  const groups = [];
  const solids = [];
  const receipts = {};
  const usedIds = new Set();

  function uniqueId(prefix, rawLabel) {
    const base = `${prefix}-${slugify(rawLabel, "node")}`;
    let candidate = base;
    let suffix = 2;
    while (usedIds.has(candidate)) {
      candidate = `${base}-${suffix}`;
      suffix += 1;
    }
    usedIds.add(candidate);
    return candidate;
  }

  // Compute flush assembled Y positions (0.05 hairline seam at t = 0; stage solver separates cleanly at t = 1)
  const layerCount = structuredGroups.length;
  const tierHeights = structuredGroups.map((entry) => (entry.children.length > 0 ? 1.24 : 0.72));
  const flushSeam = 0.05;
  const totalStackHeight =
    tierHeights.reduce((sum, h) => sum + h, 0) + flushSeam * Math.max(0, layerCount - 1);
  let cursorTopY = totalStackHeight / 2;

  structuredGroups.forEach((entry, idx) => {
    const palette = PALETTE[idx % PALETTE.length];
    const groupId = uniqueId("grp", entry.parent.title);
    const height = tierHeights[idx];
    const yPos = round3(cursorTopY - height / 2);
    cursorTopY -= height + flushSeam;
    const explodeY = round3(((layerCount - 1) / 2 - idx) * 1.45);

    groups.push({
      id: groupId,
      label: truncateText(entry.parent.title, 64),
      explodeOffset: [0, explodeY, 0],
      order: idx + 1,
    });

    const hasChildren = entry.children.length > 0;
    const parentSolidId = uniqueId(hasChildren ? "shell" : "layer", entry.parent.title);
    const parentReceiptId = `rcpt-${parentSolidId}`;
    const width = round3(clamp(5.2 - idx * 0.2, 3.8, 5.4));
    const depth = round3(clamp(3.8 - idx * 0.14, 2.9, 4.0));

    const parentMetrics = [];
    if (idx === 0 && meta) {
      if (meta.stars !== null) parentMetrics.push({ label: "Stars", value: formatNumber(meta.stars) });
      if (meta.forks !== null) parentMetrics.push({ label: "Forks", value: formatNumber(meta.forks) });
      if (meta.language) parentMetrics.push({ label: "Language", value: meta.language });
      if (meta.license) parentMetrics.push({ label: "License", value: meta.license });
    } else {
      parentMetrics.push({ label: "Source Host", value: parsedUrl.hostname });
      if (entry.parent.level !== null) {
        parentMetrics.push({ label: "Section Depth", value: `H${entry.parent.level}` });
      } else {
        parentMetrics.push({ label: "Excerpt", value: `Paragraph ${idx + 1}` });
      }
      if (entry.parent.tokens.length > 0) {
        parentMetrics.push({ label: "Referenced", value: truncateText(entry.parent.tokens.join(", "), 48) });
      }
      parentMetrics.push({ label: "Words Parsed", value: formatNumber(entry.parent.wordCount) });
    }

    solids.push({
      id: parentSolidId,
      groupId,
      kind: "box",
      label: truncateText(entry.parent.title, 64),
      role: hasChildren ? "shell" : "layer",
      evidenceTier: "verified",
      position: [0, yPos, 0],
      size: [width, height, depth],
      rotationDeg: [0, 0, 0],
      localExplodeOffset: [0, 0, 0],
      color: palette.shell,
      opacity: hasChildren ? 0.32 : 0.9,
      clippable: hasChildren,
      receiptId: parentReceiptId,
    });

    receipts[parentReceiptId] = {
      id: parentReceiptId,
      title: truncateText(entry.parent.title, 100),
      badge,
      evidenceTier: "verified",
      sourceTool,
      sourceUrl: entry.parent.anchorUrl,
      sourcePath: isRepoReadmeUrl
        ? `${repoSlug} / README.md > ${entry.parent.title}`
        : `${parsedUrl.hostname}${parsedUrl.pathname} > ${entry.parent.title}`,
      verbatimQuote: entry.parent.snippet,
      metrics: parentMetrics.slice(0, 6),
      observedAt,
    };

    entry.children.forEach((child, cIdx) => {
      const childSolidId = uniqueId("core", child.title);
      const childReceiptId = `rcpt-${childSolidId}`;
      const childCount = entry.children.length;
      const xOffset =
        childCount === 1 ? 0 : round3((cIdx - (childCount - 1) / 2) * (width * 0.42));
      const localExplodeX = childCount === 1 ? 0 : round3(cIdx === 0 ? -0.95 : 0.95);
      const localExplodeZ = 0.95;

      solids.push({
        id: childSolidId,
        groupId,
        kind: cIdx % 2 === 0 ? "cyl" : "box",
        label: truncateText(child.title, 64),
        role: "core",
        evidenceTier: "verified",
        position: [xOffset, yPos, 0],
        size: cIdx % 2 === 0 ? [0.64, 0.78, 0.64] : [1.3, 0.76, 1.2],
        rotationDeg: [0, 0, 0],
        localExplodeOffset: [localExplodeX, 0, localExplodeZ],
        color: palette.cores[cIdx % palette.cores.length],
        opacity: 0.95,
        clippable: false,
        receiptId: childReceiptId,
      });

      const childMetrics = [
        { label: "Parent Layer", value: truncateText(entry.parent.title, 48) },
        {
          label: child.isBulletCore ? "Source Element" : "Section Depth",
          value: child.isBulletCore ? "List Item" : `H${child.level}`,
        },
      ];
      if (child.tokens.length > 0) {
        childMetrics.push({ label: "Referenced", value: truncateText(child.tokens.join(", "), 48) });
      }
      childMetrics.push({ label: "Words Parsed", value: formatNumber(child.wordCount) });

      receipts[childReceiptId] = {
        id: childReceiptId,
        title: truncateText(child.title, 100),
        badge,
        evidenceTier: "verified",
        sourceTool,
        sourceUrl: child.anchorUrl,
        sourcePath: isRepoReadmeUrl
          ? `${repoSlug} / README.md > ${entry.parent.title} > ${child.title}`
          : `${parsedUrl.hostname}${parsedUrl.pathname} > ${entry.parent.title} > ${child.title}`,
        verbatimQuote: child.snippet,
        metrics: childMetrics.slice(0, 6),
        observedAt,
      };
    });
  });

  const candidate = {
    schemaVersion: "1.0",
    id: slugify(`${mode}-${repoSlug}`, "live-cutaway"),
    mode,
    title: sceneTitle,
    subtitle: sceneSubtitle,
    target: sceneTarget,
    verificationBadge,
    creditCost: resolvedCreditCost,
    explodeAxis: [0, 1, 0],
    cutawayPlane: { normal: [0, 0, -1], constant: 0.15 },
    camera: { distance: 13.5, azimuthDeg: 38, elevationDeg: 26 },
    groups,
    solids,
    receipts,
  };

  const validated = validateCutawayScene(candidate);
  if (!validated.ok) {
    throw new Error(`Compiled repo/url scene failed schema validation: ${validated.errors.join("; ")}`);
  }
  return validated.scene;
}

function classifyPeriodGranularity(period) {
  const periodType = String(period?.periodType || "").trim();
  const periodId = String(period?.periodId || "").trim();
  const periodDuration = String(period?.periodDuration || "").trim();

  if (/^annual$/i.test(periodType) || /\bannual\b|_annual_/i.test(periodId)) {
    return "annual";
  }
  if (
    /^quarterly$/i.test(periodType) ||
    /(?:^|_)q[1-4](?:_|$|\b)/i.test(periodId) ||
    /quarter/i.test(periodId) ||
    /^3\s*months?$/i.test(periodDuration)
  ) {
    return "quarterly";
  }
  if (/^ltm$/i.test(periodType)) {
    return "ltm";
  }
  if (/semi/i.test(periodType)) {
    return "semi-annual";
  }
  if (Number.isFinite(Number(period?.fiscalQuarter)) && Number(period.fiscalQuarter) >= 1 && Number(period.fiscalQuarter) <= 4) {
    return "quarterly";
  }
  return "annual";
}

function getQuarterNumber(period) {
  const q = Number(period?.fiscalQuarter);
  if (Number.isFinite(q) && q >= 1 && q <= 4) {
    return q;
  }
  const match = String(period?.periodId || "").match(/(?:^|_)q([1-4])(?:_|$|\b)/i);
  return match ? Number(match[1]) : null;
}

function findConsecutivePriorPeriod(latest, periods) {
  const latestGran = classifyPeriodGranularity(latest);
  const sameGranularity = periods.filter(
    (p) => p !== latest && classifyPeriodGranularity(p) === latestGran,
  );

  const latestFy = Number(latest?.fiscalYear);
  if (latestGran === "quarterly") {
    const latestQ = getQuarterNumber(latest);
    if (Number.isFinite(latestFy) && latestFy > 0 && latestQ !== null) {
      return (
        sameGranularity.find(
          (p) => Number(p?.fiscalYear) === latestFy - 1 && getQuarterNumber(p) === latestQ,
        ) || null
      );
    }
    const latestTs = Date.parse(String(latest?.reportDate || ""));
    if (Number.isFinite(latestTs)) {
      const DAY_MS = 86400000;
      return (
        sameGranularity.find((p) => {
          const ts = Date.parse(String(p?.reportDate || ""));
          if (!Number.isFinite(ts)) return false;
          const deltaDays = (latestTs - ts) / DAY_MS;
          return deltaDays >= 330 && deltaDays <= 400;
        }) || null
      );
    }
    return null;
  }

  if (Number.isFinite(latestFy) && latestFy > 0) {
    return sameGranularity.find((p) => Number(p?.fiscalYear) === latestFy - 1) || null;
  }

  const latestTs = Date.parse(String(latest?.reportDate || ""));
  if (Number.isFinite(latestTs)) {
    const DAY_MS = 86400000;
    return (
      sameGranularity.find((p) => {
        const ts = Date.parse(String(p?.reportDate || ""));
        if (!Number.isFinite(ts)) return false;
        const deltaDays = (latestTs - ts) / DAY_MS;
        return deltaDays >= 300 && deltaDays <= 430;
      }) || null
    );
  }
  return null;
}

/**
 * Compiles Fiscal.ai company/profile + company/segments-and-kpis into a proportional 3D cutaway.
 * Handles isRollup segment groups, currency-aware formatting, full-population revenue totals,
 * annual/quarterly granularity & YoY matching, strict inner-core containment, and raw-field receipts.
 *
 * @param {{ ticker?: string, profile?: object, segmentsPayload: object, observedAt?: string, creditCost?: number }} params
 */
export function compileFiscalSegmentsScene({
  ticker = "",
  profile = {},
  segmentsPayload,
  observedAt = new Date().toISOString(),
  creditCost = 60,
}) {
  const prof = profile?.data && typeof profile.data === "object" ? profile.data : profile || {};
  const segRoot =
    segmentsPayload?.data && !Array.isArray(segmentsPayload.data)
      ? segmentsPayload.data
      : segmentsPayload || {};

  const validPeriods = (Array.isArray(segRoot.data) ? segRoot.data : []).filter(
    (p) => p && p.metricsValues && typeof p.metricsValues === "object",
  );
  if (validPeriods.length === 0) {
    throw new Error("Fiscal.ai segments payload is missing data[0].metricsValues");
  }

  // Prefer annual audited period when available; otherwise fall back to latest reported period.
  const latest =
    validPeriods.find((p) => classifyPeriodGranularity(p) === "annual") || validPeriods[0];
  const latestGranularity = classifyPeriodGranularity(latest);
  const prior = findConsecutivePriorPeriod(latest, validPeriods);

  const currencyCode =
    String(
      latest.currency ||
        latest.reportingCurrency ||
        segRoot.currency ||
        segRoot.reportingCurrency ||
        prof.reportingCurrency ||
        prof.currency ||
        "USD",
    )
      .trim()
      .toUpperCase() || "USD";

  const values = latest.metricsValues;
  const priorValues = prior?.metricsValues || {};
  const symbol = (ticker || prof.primaryListing?.ticker || prof.companyKey || "TICKER")
    .replace(/^ticker:/i, "")
    .toUpperCase();
  const companyName = stripEmDash(prof.displayNameEnglish || prof.legalNameEnglish || symbol);
  const companyKey = prof.companyKey || symbol;
  const cikDigits = String(prof.cik || "").replace(/\D/g, "");
  const paddedCik = cikDigits ? cikDigits.padStart(10, "0") : "";
  const edgarCompanyUrl = paddedCik
    ? `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${paddedCik}`
    : "https://www.sec.gov/edgar/searchedgar/companysearch";
  const edgarAnnualUrl = paddedCik
    ? `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${paddedCik}&type=10-K`
    : "https://www.sec.gov/edgar/searchedgar/companysearch";

  const latestQuarter = getQuarterNumber(latest);
  const periodLabel =
    latestGranularity === "annual"
      ? latest.fiscalYear
        ? `FY${latest.fiscalYear}`
        : latest.periodId || "Latest Annual"
      : latestGranularity === "quarterly" && latestQuarter && latest.fiscalYear
        ? `Q${latestQuarter} FY${latest.fiscalYear}`
        : latest.periodId || (latest.fiscalYear ? `FY${latest.fiscalYear}` : "Latest Period");
  const reportDate = latest.reportDate || latest.periodId || "latest";

  const metricMetaById = new Map();
  for (const metaItem of Array.isArray(segRoot.metrics) ? segRoot.metrics : []) {
    if (metaItem?.metricId) {
      metricMetaById.set(metaItem.metricId, metaItem);
    }
  }

  const nonRevenueGroupRe =
    /\b(?:operating income|net income|gross profit|operating profit|net profit|operating expenses?|expenses?|cost of|ebit|ebitda|cash flow|capex|profitability)\b/i;
  const nonRevenueMetricRe =
    /\b(?:operating income|net income|gross profit|operating profit|net profit|operating expenses?|expenses?|cost of revenue|cost of sales|ebit|ebitda|cash flow|capex|research and development|selling,?\s+general)\b/i;
  const pureMarginRe = /\b(?:gross|operating|net|ebitda|profit)\s+margin\b|\bmargin\s*(?:\(%?\)|%|$)/i;

  function isNonRevenueLabel(label) {
    const clean = String(label || "").trim();
    if (!clean) return false;
    if (nonRevenueMetricRe.test(clean)) return true;
    // Allow legitimate revenue lines containing "margin" (e.g. "Margin Lending Revenue"), while rejecting margin metrics
    if (pureMarginRe.test(clean) && !/\brevenue\b/i.test(clean)) return true;
    return false;
  }

  function isNonRevenueGroupTitle(title) {
    const clean = String(title || "").trim();
    if (!clean) return false;
    if (nonRevenueGroupRe.test(clean)) return true;
    if (/\bmargin\b/i.test(clean) && !/\brevenue\b/i.test(clean)) return true;
    return false;
  }

  function isCurrencyRevenueMetric(metricId, inlineMetric = null) {
    if (inlineMetric) {
      if (inlineMetric.isCurrency === false) {
        return false;
      }
      if (inlineMetric.metricFormat && NON_CURRENCY_FORMAT_RE.test(String(inlineMetric.metricFormat))) {
        return false;
      }
      const inlineLabel = String(inlineMetric.metricName || inlineMetric.metricLabel || "");
      if (inlineLabel && isNonRevenueLabel(inlineLabel)) {
        return false;
      }
    }
    const meta = metricMetaById.get(metricId);
    if (!meta) {
      return true;
    }
    if (meta.isCurrency === false) {
      return false;
    }
    if (meta.metricFormat && NON_CURRENCY_FORMAT_RE.test(String(meta.metricFormat))) {
      return false;
    }
    if (meta.metricName && isNonRevenueLabel(meta.metricName)) {
      return false;
    }
    return true;
  }

  const segmentGroups = Array.isArray(segRoot.segmentGroups) ? segRoot.segmentGroups : [];
  const hasPositiveCurrency = (g) =>
    Array.isArray(g?.metrics) &&
    g.metrics.some((m) => isCurrencyRevenueMetric(m.metricId, m) && Number(values[m.metricId]) > 0);

  let chosenGroup = segmentGroups.find(
    (g) => /^revenue$/i.test(String(g?.title || "").trim()) && hasPositiveCurrency(g),
  );
  if (!chosenGroup) {
    chosenGroup = segmentGroups.find((g) => {
      const title = String(g?.title || "").trim();
      return /\brevenue\b/i.test(title) && !isNonRevenueGroupTitle(title) && hasPositiveCurrency(g);
    });
  }
  if (!chosenGroup) {
    chosenGroup = segmentGroups.find((g) => {
      const title = String(g?.title || "").trim();
      return !isNonRevenueGroupTitle(title) && hasPositiveCurrency(g);
    });
  }

  if (segmentGroups.length > 0 && !chosenGroup) {
    const err = new Error(
      "Fiscal.ai segments payload contains no positive currency revenue segment group (operating income/margin groups cannot be labeled as revenue).",
    );
    err.status = 422;
    throw err;
  }

  const groupMetrics = Array.isArray(chosenGroup?.metrics)
    ? chosenGroup.metrics.filter((m) => isCurrencyRevenueMetric(m.metricId, m))
    : (Array.isArray(segRoot.metrics) ? segRoot.metrics : [])
        .filter((m) => m.metricType === "Segment" && isCurrencyRevenueMetric(m.metricId, m))
        .map((m) => ({
          metricId: m.metricId,
          metricName: m.metricName,
          isRollup: Boolean(m.isRollup),
          rollupMetrics: Array.isArray(m.rollupMetrics) ? m.rollupMetrics : [],
          isCurrency: m.isCurrency,
          metricFormat: m.metricFormat,
        }));

  // Reject duplicate positive metricIds in the selected group so revenue is never double-counted.
  const seenPositiveMetricIds = new Set();
  for (const metric of groupMetrics) {
    const val = Number(values[metric.metricId]);
    if (!Number.isFinite(val) || val <= 0) continue;
    if (seenPositiveMetricIds.has(metric.metricId)) {
      const err = new Error(
        `Duplicate financial metricId "${metric.metricId}" in segment group; refusing to double-count revenue.`,
      );
      err.status = 422;
      throw err;
    }
    seenPositiveMetricIds.add(metric.metricId);
    if (metric.isRollup && Array.isArray(metric.rollupMetrics)) {
      const seenChildIds = new Set();
      for (const child of metric.rollupMetrics) {
        const cVal = Number(values[child.metricId]);
        if (!Number.isFinite(cVal) || cVal <= 0) continue;
        if (seenChildIds.has(child.metricId)) {
          const err = new Error(
            `Duplicate rollup child metricId "${child.metricId}" under "${metric.metricId}"; refusing to double-count revenue.`,
          );
          err.status = 422;
          throw err;
        }
        seenChildIds.add(child.metricId);
      }
    }
  }

  // Map child metric IDs ONLY when the parent rollup itself has a positive currency value.
  const childIdSet = new Set();
  const metricById = new Map();
  for (const metric of groupMetrics) {
    metricById.set(metric.metricId, metric);
    const parentVal = Number(values[metric.metricId]);
    if (
      metric.isRollup &&
      Array.isArray(metric.rollupMetrics) &&
      isCurrencyRevenueMetric(metric.metricId, metric) &&
      Number.isFinite(parentVal) &&
      parentVal > 0
    ) {
      for (const child of metric.rollupMetrics) {
        if (isCurrencyRevenueMetric(child.metricId, child) && Number(values[child.metricId]) > 0) {
          childIdSet.add(child.metricId);
        }
      }
    }
  }

  const allTopSegments = groupMetrics
    .filter(
      (m) =>
        !childIdSet.has(m.metricId) &&
        isCurrencyRevenueMetric(m.metricId, m) &&
        Number(values[m.metricId]) > 0,
    )
    .map((m) => {
      const value = Number(values[m.metricId]);
      const priorVal = Number(priorValues[m.metricId]);
      const children =
        m.isRollup && Array.isArray(m.rollupMetrics)
          ? m.rollupMetrics
              .filter((c) => isCurrencyRevenueMetric(c.metricId, c) && Number(values[c.metricId]) > 0)
              .map((c) => {
                const cVal = Number(values[c.metricId]);
                const cPrior = Number(priorValues[c.metricId]);
                return {
                  metricId: c.metricId,
                  name: stripEmDash(c.metricLabel || metricById.get(c.metricId)?.metricName || c.metricId),
                  value: cVal,
                  priorValue: Number.isFinite(cPrior) && cPrior > 0 ? cPrior : null,
                };
              })
              .sort((a, b) => b.value - a.value)
          : [];
      return {
        metricId: m.metricId,
        name: stripEmDash(m.metricName || m.metricId),
        isRollup: Boolean(m.isRollup && children.length > 0),
        value,
        priorValue: Number.isFinite(priorVal) && priorVal > 0 ? priorVal : null,
        children,
      };
    })
    .sort((a, b) => b.value - a.value);

  if (allTopSegments.length === 0) {
    throw new Error("Fiscal.ai segments payload contains no positive currency revenue segment metrics");
  }

  // Compute total revenue across ALL positive top-level currency segments before capping display rows.
  const totalRevenue = allTopSegments.reduce((sum, seg) => sum + seg.value, 0);
  const topSegments = allTopSegments.slice(0, 8);

  const groups = [];
  const solids = [];
  const receipts = {};
  const usedFiscalIds = new Set();
  function uniqueFiscalId(prefix, rawLabel, fallback) {
    const base = `${prefix}-${slugify(rawLabel, fallback)}`;
    let candidate = base;
    let suffix = 2;
    while (usedFiscalIds.has(candidate)) {
      candidate = `${base}-${suffix}`;
      suffix += 1;
    }
    usedFiscalIds.add(candidate);
    return candidate;
  }
  const segmentColors = ["#10b981", "#38bdf8", "#818cf8", "#a78bfa", "#f59e0b", "#f97316", "#2dd4bf", "#fb7185"];
  const coreColors = ["#34d399", "#22d3ee", "#60a5fa", "#a78bfa", "#f59e0b", "#fb7185"];

  const heights = topSegments.map((seg) => {
    const share = seg.value / totalRevenue;
    const minHeight = seg.isRollup ? 0.72 : 0.48;
    return round3(clamp(0.45 + Math.pow(share, 0.55) * 3.1, minHeight, 3.8));
  });

  const gap = 0.05;
  const totalHeight = heights.reduce((a, b) => a + b, 0) + gap * (heights.length - 1);
  let cursorY = -totalHeight / 2;

  const topSourceUrl = latestGranularity === "annual" ? edgarAnnualUrl : edgarCompanyUrl;
  const resolvedCreditCost =
    Number.isFinite(Number(creditCost)) && Number(creditCost) >= 0 ? Number(creditCost) : 60;

  topSegments.forEach((seg, idx) => {
    const share = seg.value / totalRevenue;
    const yoyRatio = prior && seg.priorValue ? (seg.value - seg.priorValue) / seg.priorValue : null;
    const height = heights[idx];
    const centerY = round3(cursorY + height / 2);
    cursorY += height + gap;

    const width = round3(clamp(2.4 + Math.pow(share, 0.42) * 3.4, 2.4, 5.8));
    const depth = round3(clamp(2.1 + Math.pow(share, 0.42) * 2.3, 2.1, 4.4));
    const cleanName = seg.name.replace(/\s+Revenue$/i, "");
    const groupId = uniqueFiscalId("grp", cleanName, `seg-${idx + 1}`);
    const explodeY = round3((idx - (topSegments.length - 1) / 2) * 1.45);
    const formattedVal = formatCurrency(seg.value, currencyCode);

    groups.push({
      id: groupId,
      label: truncateText(`${cleanName} (${formattedVal})`, 64),
      explodeOffset: [0, explodeY, 0],
      order: idx + 1,
    });

    const solidId = uniqueFiscalId(seg.isRollup ? "shell" : "seg", cleanName, `s${idx + 1}`);
    const receiptId = uniqueFiscalId("rcpt", seg.metricId, solidId);
    const baseColor = segmentColors[idx % segmentColors.length];

    solids.push({
      id: solidId,
      groupId,
      kind: "box",
      label: truncateText(`${cleanName} (${formattedVal})`, 64),
      role: seg.isRollup ? "shell" : "layer",
      evidenceTier: "verified",
      position: [0, centerY, 0],
      size: [width, height, depth],
      rotationDeg: [0, 0, 0],
      localExplodeOffset: [0, 0, 0],
      color: baseColor,
      opacity: seg.isRollup ? 0.32 : 0.9,
      clippable: seg.isRollup,
      receiptId,
    });

    const segMetrics = [
      { label: `${periodLabel} Revenue`, value: formattedVal },
      { label: "Revenue Share", value: `${(share * 100).toFixed(1)}%` },
      { label: "Metric ID", value: seg.metricId },
      { label: "Report Date", value: String(reportDate) },
    ];
    if (yoyRatio !== null) {
      segMetrics.splice(2, 0, { label: "YoY Growth", value: formatSignedPct(yoyRatio) });
    }
    if (idx === 0 && prof.marketCapUsd) {
      segMetrics.push({ label: "Market Cap", value: formatUsd(prof.marketCapUsd) });
    }

    const segQuoteParts = [
      `companyKey=${companyKey}`,
      `periodId=${latest.periodId || periodLabel}`,
      `reportDate=${reportDate}`,
      `currency=${currencyCode}`,
      `metricId=${seg.metricId}`,
      `metricName=${seg.name}`,
      `metricsValues[${seg.metricId}]=${seg.value}`,
      `isRollup=${seg.isRollup}`,
    ];
    if (prior && seg.priorValue !== null) {
      segQuoteParts.push(`priorPeriodId=${prior.periodId || `FY${prior.fiscalYear}`}`);
      segQuoteParts.push(`priorValue=${seg.priorValue}`);
    }
    if (paddedCik) {
      segQuoteParts.push(`cik=${paddedCik}`);
    }

    receipts[receiptId] = {
      id: receiptId,
      title: truncateText(`${companyName} - ${seg.name}`, 100),
      badge: `Alexandria Fiscal.ai - ${periodLabel}`,
      evidenceTier: "verified",
      sourceTool: "alexandria:fiscal-ai/company/segments-and-kpis",
      sourceUrl: topSourceUrl,
      sourcePath: `${companyKey} / ${latest.periodId || periodLabel} / ${seg.metricId}`,
      verbatimQuote: truncateText(segQuoteParts.join(" | "), 580),
      metrics: segMetrics.slice(0, 6),
      observedAt,
    };

    if (seg.isRollup && seg.children.length > 0) {
      const childCount = seg.children.length;
      const wallMargin = 0.18;
      const usableWidth = Math.max(0.24, width - wallMargin * 2);
      const slotWidth = usableWidth / childCount;
      const depthLimit = Math.max(0.08, depth / 2 - wallMargin);
      const maxCylHeight = Math.max(0.08, height - 0.2);

      seg.children.forEach((child, cIdx) => {
        const childShareTotal = child.value / totalRevenue;
        const childShareParent = child.value / seg.value;
        const childYoy = prior && child.priorValue ? (child.value - child.priorValue) / child.priorValue : null;
        const cleanChild = child.name.replace(/\s+Revenue$/i, "");
        const childSolidId = uniqueFiscalId("core", cleanChild, `c${idx + 1}-${cIdx + 1}`);
        const childReceiptId = uniqueFiscalId("rcpt", child.metricId, childSolidId);
        const formattedChildVal = formatCurrency(child.value, currencyCode);

        const xPos = round3(-usableWidth / 2 + slotWidth * (cIdx + 0.5));
        const xEdgeLimit = Math.max(0.08, width / 2 - wallMargin - Math.abs(xPos));
        const slotLimit = childCount === 1 ? usableWidth / 2 : Math.max(0.08, slotWidth / 2 - 0.08);
        const maxRadius = Math.max(0.08, Math.min(xEdgeLimit, depthLimit, slotLimit));
        const targetRadius = 0.22 + Math.pow(childShareParent, 0.5) * Math.max(0, maxRadius - 0.22);
        const radius = Math.max(0.08, floor3(clamp(targetRadius, 0.08, maxRadius)));
        const targetHeight = maxCylHeight * (0.55 + childShareParent * 0.45);
        const cylHeight = Math.max(0.08, floor3(clamp(targetHeight, 0.08, maxCylHeight)));

        const localX =
          childCount === 1
            ? 0
            : round3(((cIdx / (childCount - 1)) * 2 - 1) * 1.1);
        const localZ = 0.95;

        solids.push({
          id: childSolidId,
          groupId,
          kind: "cyl",
          label: truncateText(`${cleanChild} (${formattedChildVal})`, 64),
          role: "core",
          evidenceTier: "verified",
          position: [xPos, centerY, 0],
          size: [radius, cylHeight, radius],
          rotationDeg: [0, 0, 0],
          localExplodeOffset: [localX, 0.2, localZ],
          color: coreColors[(idx * 2 + cIdx) % coreColors.length],
          opacity: 0.95,
          clippable: false,
          receiptId: childReceiptId,
        });

        const childMetrics = [
          { label: `${periodLabel} Revenue`, value: formattedChildVal },
          { label: "Total Share", value: `${(childShareTotal * 100).toFixed(1)}%` },
          { label: "Parent Rollup", value: truncateText(cleanName, 40) },
          { label: "Metric ID", value: child.metricId },
        ];
        if (childYoy !== null) {
          childMetrics.splice(2, 0, { label: "YoY Growth", value: formatSignedPct(childYoy) });
        }

        const childQuoteParts = [
          `companyKey=${companyKey}`,
          `periodId=${latest.periodId || periodLabel}`,
          `reportDate=${reportDate}`,
          `currency=${currencyCode}`,
          `metricId=${child.metricId}`,
          `metricName=${child.name}`,
          `metricsValues[${child.metricId}]=${child.value}`,
          `parentRollup=${seg.metricId}`,
        ];
        if (prior && child.priorValue !== null) {
          childQuoteParts.push(`priorPeriodId=${prior.periodId || `FY${prior.fiscalYear}`}`);
          childQuoteParts.push(`priorValue=${child.priorValue}`);
        }
        if (paddedCik) {
          childQuoteParts.push(`cik=${paddedCik}`);
        }

        receipts[childReceiptId] = {
          id: childReceiptId,
          title: truncateText(`${cleanChild} Core (${cleanName} Rollup)`, 100),
          badge: `Alexandria Fiscal.ai - ${periodLabel} Segment Taxonomy`,
          evidenceTier: "verified",
          sourceTool: "alexandria:fiscal-ai/company/segments-and-kpis",
          sourceUrl: edgarCompanyUrl,
          sourcePath: `${companyKey} / ${latest.periodId || periodLabel} / ${child.metricId}`,
          verbatimQuote: truncateText(childQuoteParts.join(" | "), 580),
          metrics: childMetrics.slice(0, 6),
          observedAt,
        };
      });
    }
  });

  const periodQualifier =
    latestGranularity === "annual"
      ? `Audited ${periodLabel}`
      : latestGranularity === "quarterly"
        ? `${periodLabel} Quarterly`
        : `${periodLabel} Reported`;

  const candidate = {
    schemaVersion: "1.0",
    id: slugify(`${symbol}-${periodLabel}`, "fiscal-cutaway"),
    mode: "ticker",
    title: truncateText(`${companyName} (${symbol}) ${periodLabel} Revenue Cutaway`, 100),
    subtitle: truncateText(
      `${periodQualifier} segment breakdown (${formatCurrency(totalRevenue, currencyCode)} total, ending ${reportDate}) via Fiscal.ai and SEC EDGAR.`,
      200,
    ),
    target: symbol,
    verificationBadge: `Alexandria Fiscal.ai - ${periodQualifier}`,
    creditCost: resolvedCreditCost,
    explodeAxis: [0, 1, 0],
    cutawayPlane: { normal: [0, 0, -1], constant: 0.2 },
    camera: { distance: 14.0, azimuthDeg: 36, elevationDeg: 24 },
    groups,
    solids,
    receipts,
  };

  const validated = validateCutawayScene(candidate);
  if (!validated.ok) {
    throw new Error(`Compiled fiscal scene failed schema validation: ${validated.errors.join("; ")}`);
  }
  return validated.scene;
}

function classifyEvidenceFromLine(line) {
  const text = String(line || "");
  if (/\bno evidence tag\b/i.test(text)) {
    return "unverified";
  }
  if (NON_EXPERIMENTAL_GO_CODE_RE.test(text)) {
    return "unverified";
  }
  if (/\bexperimental\b/i.test(text) || EXPERIMENTAL_GO_CODE_RE.test(text)) {
    return "experimental";
  }
  return "unverified";
}

function extractRegexAll(text, regex) {
  const out = [];
  for (const match of String(text || "").matchAll(regex)) {
    if (match[0] && !out.includes(match[0])) {
      out.push(match[0]);
    }
  }
  return out;
}

function deriveOrganelleLabel(key, citedEntries) {
  const joined = citedEntries.map((e) => e.text).join(" ");
  switch (key) {
    case "cytoplasm": {
      const hasMembrane = /\b(?:plasma membrane|cell membrane)\b/i.test(joined);
      const hasCytoplasm = /\bcytoplasm\b/i.test(joined);
      const hasCytosol = /\bcytosol\b/i.test(joined);
      if (hasMembrane && (hasCytoplasm || hasCytosol)) return "Plasma Membrane & Cytoplasm";
      if (hasMembrane) return "Plasma Membrane";
      if (hasCytoplasm && hasCytosol) return "Cytoplasm & Cytosol Shell";
      if (hasCytosol) return "Cytosol Shell";
      return "Cytoplasm Shell";
    }
    case "nucleus":
      return /\bnuclear envelope\b/i.test(joined) ? "Nuclear Envelope Shell" : "Nucleus Shell";
    case "chromatin": {
      const hasChromatin = /\bchromatin\b/i.test(joined);
      const hasNucleoplasm = /\bnucleoplasm\b/i.test(joined);
      const hasMatrix = /\bnuclear matrix\b/i.test(joined);
      if (hasChromatin && hasNucleoplasm) return "Chromatin & Nucleoplasm";
      if (hasChromatin) return "Chromatin";
      if (hasNucleoplasm) return "Nucleoplasm";
      if (hasMatrix) return "Nuclear Matrix";
      return "Nucleoplasm";
    }
    case "pml": {
      const hasPml = /\bPML bod(?:y|ies)\b/i.test(joined);
      const hasNucleolus = /\bnucleolus\b/i.test(joined);
      if (hasPml && hasNucleolus) return "PML Body & Nucleolus";
      if (hasPml) return "PML Body";
      return "Nucleolus";
    }
    case "mitochondrion": {
      if (/\bmitochondri(?:on|al) matrix\b/i.test(joined)) return "Mitochondrion Matrix";
      if (/\bouter membrane\b/i.test(joined)) return "Mitochondrial Outer Membrane";
      if (/\binner membrane\b/i.test(joined)) return "Mitochondrial Inner Membrane";
      return "Mitochondrion";
    }
    case "er":
      return "Endoplasmic Reticulum";
    case "centrosome":
      return /\bcentrosome\b/i.test(joined) ? "Centrosome" : "Microtubule Organizing Center";
    default:
      return key;
  }
}

/**
 * Compiles UniProtKB/Swiss-Prot markdown into a 3D cell cutaway, accurately separating
 * Experimental locations from electronic/untagged statements and refusing missing/function-only entries.
 *
 * @param {{ protein?: string, uniprotMarkdown: string, observedAt?: string }} params
 */
export function compileProteinScene({
  protein = "",
  uniprotMarkdown = "",
  rawEntries = null,
  releaseTag: explicitReleaseTag = "",
  sourceTool = "firecrawl:research_lookup_protein",
  observedAt = new Date().toISOString(),
  creditCost = 1,
}) {
  const md = String(uniprotMarkdown || "").trim();
  if (!md || UNIPROT_SENTINEL_RE.test(md)) {
    const err = new Error("UniProt markdown is empty or reports no matching Swiss-Prot entry.");
    err.status = 422;
    throw err;
  }

  const lines = md.split(/\r?\n/);
  const headerLine = lines.find((line) => line.trim().startsWith("#")) || lines[0] || "";
  const headerMatch = headerLine.match(/^#?\s*([A-Za-z0-9_-]+)\s*\(([A-Z0-9]+)(?:,\s*([A-Z0-9_]+))?\)(?:,\s*(.+))?$/i);

  const symbol = (headerMatch?.[1] || protein || "PROTEIN").replace(/^protein:/i, "").toUpperCase();
  const accession = headerMatch?.[2] || "";
  const entryName = headerMatch?.[3] || "";
  const organism = stripEmDash((headerMatch?.[4] || "Homo sapiens").trim());

  const summaryLine = stripEmDash(
    (lines.find(
      (l, idx) =>
        idx > 0 &&
        l.trim() &&
        !l.trim().startsWith("-") &&
        !/^(?:Subcellular|GO |Function|Source:)/i.test(l.trim()) &&
        !UNIPROT_SENTINEL_RE.test(l.trim()),
    ) || `${symbol} subcellular architecture from UniProtKB/Swiss-Prot.`).trim(),
  );

  const sourceMatch = md.match(/Source:\s*(https:\/\/[^\s)]+)/i);
  const rawSourceUrl = sourceMatch ? sourceMatch[1].replace(/[.,;]+$/, "") : "";
  const sourceUrl = isSafePublicHttpsUrl(rawSourceUrl)
    ? rawSourceUrl
    : accession
      ? `https://www.uniprot.org/uniprotkb/${accession}/entry`
      : `https://www.uniprot.org/uniprotkb?query=${encodeURIComponent(symbol)}`;

  const releaseMatch = md.match(/release\s+([0-9]{4}_[0-9]{2})/i);
  const releaseTag = String(explicitReleaseTag || releaseMatch?.[1] || "").trim();
  const releaseLabel = releaseTag ? `UniProtKB/Swiss-Prot ${releaseTag}` : "UniProtKB/Swiss-Prot";
  const useVerbatimRaw = Array.isArray(rawEntries) && rawEntries.length > 0;

  let localizationEntries = [];
  if (useVerbatimRaw) {
    localizationEntries = rawEntries.filter((e) => e.section === "subcellular" || e.section === "go");
  } else {
    let activeSection = "header";
    const entries = [];
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      if (/^Subcellular location/i.test(trimmed)) {
        activeSection = "subcellular";
        continue;
      }
      if (/^GO cellular component/i.test(trimmed)) {
        activeSection = "go";
        continue;
      }
      if (/^Function/i.test(trimmed)) {
        activeSection = "function";
        continue;
      }
      if (/^Source:/i.test(trimmed)) {
        activeSection = "source";
        continue;
      }
      if (trimmed.startsWith("- ")) {
        const content = stripEmDash(trimmed.slice(2).trim());
        if (!content || UNIPROT_SENTINEL_RE.test(content)) {
          continue;
        }
        entries.push({
          section: activeSection,
          text: content,
          evidenceTier: classifyEvidenceFromLine(content),
          pmids: extractRegexAll(content, /pmid:\d+/gi),
          goTerms: extractRegexAll(content, /GO:\d{7}/g),
        });
      }
    }
    localizationEntries = entries.filter((e) => e.section === "subcellular" || e.section === "go");
  }

  function selectProteinQuote(items) {
    if (useVerbatimRaw) {
      // Pick the single richest verbatim JSON string without synthesizing punctuation or " | " joins
      const candidates = items
        .map((m) => String(m.rawQuote || "").trim())
        .filter((q) => q.length > 0 && q.length <= 570);
      if (candidates.length > 0) {
        candidates.sort((a, b) => b.length - a.length);
        return candidates[0];
      }
      const firstRaw = String(items[0]?.rawQuote || items[0]?.text || "").trim();
      return firstRaw.length <= 570 ? firstRaw : firstRaw.slice(0, 570);
    }
    return truncateText(items.map((m) => m.text).join(" | "), 570);
  }
  if (localizationEntries.length === 0) {
    const err = new Error(
      "UniProt entry contains no subcellular location or GO cellular component statements; refusing to fabricate a cell cutaway.",
    );
    err.status = 422;
    throw err;
  }

  const organelleSpecs = [
    {
      key: "cytoplasm",
      id: "shell-cytoplasm",
      groupId: "grp-plasma-cytoplasm",
      groupLabel: "Cytoplasmic Boundary",
      explodeOffset: [0, 0, 0],
      kind: "ball",
      role: "shell",
      position: [0, 0, 0],
      size: [4.1, 3.75, 4.1],
      rotationDeg: [0, 0, 0],
      localExplodeOffset: [0, 0, 0],
      color: "#38bdf8",
      opacity: 0.24,
      clippable: true,
      match: /\b(?:cytoplasm|cytosol|plasma membrane|cell membrane)\b/i,
      exclude: /\[molecule:\s*Isoform|\bcentrosome\b/i,
    },
    {
      key: "nucleus",
      id: "shell-nuclear-envelope",
      groupId: "grp-nucleus",
      groupLabel: "Nucleus & Interior",
      explodeOffset: [0, 1.1, 0],
      kind: "ball",
      role: "shell",
      position: [0, 0.4, 0],
      size: [1.78, 1.68, 1.78],
      rotationDeg: [0, 0, 0],
      localExplodeOffset: [0, 0, 0],
      color: "#818cf8",
      opacity: 0.36,
      clippable: true,
      match: /\bnucleus\b/i,
      exclude: /\[molecule:\s*Isoform|\bPML body\b/i,
    },
    {
      key: "chromatin",
      id: "core-chromatin-nucleoplasm",
      groupId: "grp-nucleus",
      groupLabel: "Nucleus & Interior",
      explodeOffset: [0, 1.1, 0],
      kind: "ball",
      role: "core",
      position: [-0.52, 0.34, 0],
      size: [0.66, 0.62, 0.66],
      rotationDeg: [0, 0, 0],
      localExplodeOffset: [-0.75, 0.35, 0.95],
      color: "#a855f7",
      opacity: 0.94,
      clippable: false,
      match: /\b(?:chromatin|nucleoplasm|nuclear matrix)\b/i,
      exclude: /\[molecule:\s*Isoform/i,
    },
    {
      key: "pml",
      id: "core-pml-body",
      groupId: "grp-nucleus",
      groupLabel: "Nucleus & Interior",
      explodeOffset: [0, 1.1, 0],
      kind: "ball",
      role: "core",
      position: [0.62, 0.62, 0.12],
      size: [0.36, 0.36, 0.36],
      rotationDeg: [0, 0, 0],
      localExplodeOffset: [0.75, 0.55, 0.95],
      color: "#f472b6",
      opacity: 0.95,
      clippable: false,
      match: /\b(?:PML body|PML bodies|nucleolus)\b/i,
      exclude: /\[molecule:\s*Isoform/i,
    },
    {
      key: "mitochondrion",
      id: "core-mitochondrion",
      groupId: "grp-mitochondrion",
      groupLabel: "Mitochondrion Matrix",
      explodeOffset: [1.65, -0.85, 0.75],
      kind: "cyl",
      role: "core",
      position: [2.65, -0.62, 0.28],
      size: [0.4, 1.12, 0.4],
      rotationDeg: [16, 14, 48],
      localExplodeOffset: [0.55, -0.25, 0.5],
      color: "#f97316",
      opacity: 0.94,
      clippable: false,
      match: /\bmitochondri/i,
      exclude: /\[molecule:\s*Isoform/i,
    },
    {
      key: "er",
      id: "layer-endoplasmic-reticulum",
      groupId: "grp-er",
      groupLabel: "Endoplasmic Reticulum",
      explodeOffset: [-1.45, -0.95, 0.65],
      kind: "ring",
      role: "layer",
      position: [-2.58, -0.78, 0.25],
      size: [0.54, 0.11, 0.11],
      rotationDeg: [68, 16, -12],
      localExplodeOffset: [-0.45, -0.25, 0.55],
      color: "#2dd4bf",
      opacity: 0.88,
      clippable: false,
      match: /\bendoplasmic reticulum\b/i,
      exclude: /\[molecule:\s*Isoform/i,
    },
    {
      key: "centrosome",
      id: "core-centrosome",
      groupId: "grp-centrosome",
      groupLabel: "Centrosome (MTOC)",
      explodeOffset: [-1.55, 1.25, 0.55],
      kind: "cyl",
      role: "core",
      position: [-2.4, 1.18, 0.25],
      size: [0.3, 0.84, 0.3],
      rotationDeg: [14, 0, -24],
      localExplodeOffset: [-0.45, 0.3, 0.45],
      color: "#10b981",
      opacity: 0.95,
      clippable: false,
      match: /\b(?:centrosome|microtubule organizing center)\b/i,
      exclude: /\[molecule:\s*Isoform/i,
    },
  ];

  const groupMap = new Map();
  const solids = [];
  const receipts = {};
  const matchedEntries = new Set();

  function ensureGroup(id, label, explodeOffset) {
    if (!groupMap.has(id)) {
      groupMap.set(id, {
        id,
        label,
        explodeOffset,
        order: groupMap.size + 1,
      });
    }
  }

  for (const spec of organelleSpecs) {
    const matched = localizationEntries.filter(
      (e) => spec.match.test(e.text) && (!spec.exclude || !spec.exclude.test(e.text)),
    );

    if (matched.length === 0) {
      continue;
    }

    matched.forEach((m) => matchedEntries.add(m));
    const experimentalMatches = matched.filter((m) => m.evidenceTier === "experimental");
    const hasExperimental = experimentalMatches.length > 0;
    const evidenceTier = hasExperimental ? "experimental" : "unverified";
    const citedEntries = hasExperimental ? experimentalMatches : matched;
    const derivedLabel = deriveOrganelleLabel(spec.key, citedEntries);
    const pmids = [...new Set(citedEntries.flatMap((m) => m.pmids))].slice(0, 4);
    const goTerms = [...new Set(citedEntries.flatMap((m) => m.goTerms))].slice(0, 3);
    const quote = selectProteinQuote(citedEntries);
    const receiptId = `rcpt-${spec.id}`;

    ensureGroup(spec.groupId, spec.groupLabel, spec.explodeOffset);

    solids.push({
      id: spec.id,
      groupId: spec.groupId,
      kind: spec.kind,
      label: truncateText(derivedLabel, 64),
      role: spec.role,
      evidenceTier,
      position: spec.position,
      size: spec.size,
      rotationDeg: spec.rotationDeg,
      localExplodeOffset: spec.localExplodeOffset,
      color: spec.color,
      opacity: spec.opacity,
      clippable: spec.clippable,
      receiptId,
    });

    const metrics = [
      { label: "UniProt", value: accession || symbol },
      { label: "Evidence", value: evidenceTier === "experimental" ? "Experimental" : "Unverified / Electronic" },
    ];
    if (goTerms.length > 0) {
      metrics.push({ label: "GO Term", value: goTerms.join(", ") });
    }
    if (pmids.length > 0) {
      metrics.push({ label: "PubMed", value: pmids.join(", ") });
    }

    receipts[receiptId] = {
      id: receiptId,
      title: truncateText(`${symbol} - ${derivedLabel}`, 100),
      badge:
        evidenceTier === "experimental"
          ? releaseLabel
          : "UniProtKB - Unverified / Electronic",
      evidenceTier,
      sourceTool,
      sourceUrl,
      sourcePath: `${accession || symbol} (${entryName || symbol}) / ${derivedLabel}`,
      verbatimQuote: quote,
      metrics: metrics.slice(0, 6),
      observedAt,
    };
  }

  // Dedicated unverified ring for remaining untagged subcellular statements (strictly separate isoform vs general notes).
  const untagged = localizationEntries.filter(
    (e) => e.section === "subcellular" && e.evidenceTier === "unverified" && !matchedEntries.has(e),
  );
  if (untagged.length > 0) {
    const isoformUntagged = untagged.filter((e) => /\[molecule:\s*Isoform/i.test(e.text));
    const hasIsoformNotes = isoformUntagged.length > 0;
    const citedUntagged = hasIsoformNotes ? isoformUntagged : untagged;
    const groupId = hasIsoformNotes ? "grp-unverified-isoforms" : "grp-unverified-notes";
    const groupLabel = hasIsoformNotes ? "Untagged Isoform Notes" : "Untagged Subcellular Notes";
    const solidLabel = hasIsoformNotes
      ? "Isoform Localization (No Evidence Tag)"
      : "Untagged Subcellular Notes (No Evidence Tag)";
    const solidId = hasIsoformNotes ? "ring-unverified-isoforms" : "ring-unverified-subcellular";
    const receiptId = `rcpt-${solidId}`;

    ensureGroup(groupId, groupLabel, [0, -2.35, 0]);
    const quote = selectProteinQuote(citedUntagged.slice(0, 4));

    solids.push({
      id: solidId,
      groupId,
      kind: "ring",
      label: solidLabel,
      role: "connector",
      evidenceTier: "unverified",
      position: [0, -2.35, 0.15],
      size: [1.8, 0.11, 0.11],
      rotationDeg: [86, 0, 0],
      localExplodeOffset: [0, -0.75, 0.7],
      color: "#f59e0b",
      opacity: 0.86,
      clippable: false,
      receiptId,
    });

    receipts[receiptId] = {
      id: receiptId,
      title: `${symbol} - ${groupLabel}`,
      badge: "UniProtKB - No Evidence Tag",
      evidenceTier: "unverified",
      sourceTool,
      sourceUrl,
      sourcePath: `${accession || symbol} / Subcellular location (No evidence tag)`,
      verbatimQuote: quote,
      metrics: [
        { label: "Evidence", value: "No evidence tag" },
        { label: "Untagged Lines", value: String(citedUntagged.length) },
        { label: "UniProt", value: accession || symbol },
      ],
      observedAt,
    };
  }

  // Real non-canonical subcellular/GO entries (e.g. Golgi apparatus, Secreted, Lysosome) when none of the 7 canonical organelles matched.
  if (solids.length === 0) {
    const primaryLoc = localizationEntries[0];
    const cleanCompartment = truncateText(
      primaryLoc.text.split(/[.(]/)[0].trim() || `${symbol} Reported Compartment`,
      64,
    );
    ensureGroup("grp-compartment", cleanCompartment, [0, 0, 0]);
    const solidId = `shell-${slugify(cleanCompartment, "compartment")}`;
    const receiptId = `rcpt-${solidId}`;
    solids.push({
      id: solidId,
      groupId: "grp-compartment",
      kind: "ball",
      label: cleanCompartment,
      role: "shell",
      evidenceTier: primaryLoc.evidenceTier,
      position: [0, 0, 0],
      size: [3.8, 3.4, 3.8],
      rotationDeg: [0, 0, 0],
      localExplodeOffset: [0, 0, 0],
      color: primaryLoc.evidenceTier === "experimental" ? "#38bdf8" : "#f59e0b",
      opacity: 0.3,
      clippable: true,
      receiptId,
    });
    receipts[receiptId] = {
      id: receiptId,
      title: `${symbol} - ${cleanCompartment}`,
      badge:
        primaryLoc.evidenceTier === "experimental"
          ? releaseLabel
          : "UniProtKB - Unverified / Electronic",
      evidenceTier: primaryLoc.evidenceTier,
      sourceTool,
      sourceUrl,
      sourcePath: `${accession || symbol} / ${cleanCompartment}`,
      verbatimQuote: selectProteinQuote([primaryLoc]),
      metrics: [
        { label: "UniProt", value: accession || symbol },
        { label: "Evidence", value: primaryLoc.evidenceTier === "experimental" ? "Experimental" : "Unverified / Electronic" },
      ],
      observedAt,
    };
  }

  const resolvedProteinCredits =
    Number.isFinite(Number(creditCost)) && Number(creditCost) >= 0 ? Number(creditCost) : 1;

  const candidate = {
    schemaVersion: "1.0",
    id: slugify(`${symbol}-${accession || "cell"}`, "protein-cutaway"),
    mode: "protein",
    title: truncateText(`${symbol} (${accession || "UniProt"}) Subcellular Cutaway`, 100),
    subtitle: truncateText(
      `${summaryLine} (${organism}, ${releaseLabel}, CC BY 4.0).`,
      200,
    ),
    target: symbol,
    verificationBadge: `${releaseLabel} - Experimental vs Untagged`,
    creditCost: resolvedProteinCredits,
    explodeAxis: [0, 1, 0],
    cutawayPlane: { normal: [0, 0, -1], constant: 0.1 },
    camera: { distance: 13.8, azimuthDeg: 34, elevationDeg: 22 },
    groups: [...groupMap.values()],
    solids,
    receipts,
  };

  const validated = validateCutawayScene(candidate);
  if (!validated.ok) {
    throw new Error(`Compiled protein scene failed schema validation: ${validated.errors.join("; ")}`);
  }
  return validated.scene;
}

const EXPERIMENTAL_ECO_RE = /^ECO:(?:0000269|0000314|0000315|0000316|0000353|0007005|0007001)$/;

function formatUniProtEvidenceSuffix(evidences) {
  const list = Array.isArray(evidences) ? evidences : [];
  if (list.length === 0) return "No evidence tag";
  const pmids = [];
  let isExperimental = false;
  for (const ev of list) {
    const code = String(ev?.evidenceCode || "");
    if (EXPERIMENTAL_ECO_RE.test(code)) isExperimental = true;
    if (ev?.source === "PubMed" && ev?.id) {
      const tag = `pmid:${ev.id}`;
      if (!pmids.includes(tag)) pmids.push(tag);
    }
  }
  if (isExperimental) {
    return pmids.length > 0 ? `Experimental [${pmids.slice(0, 4).join(", ")}]` : "Experimental";
  }
  return pmids.length > 0 ? `Electronic [${pmids.slice(0, 3).join(", ")}]` : "Electronic";
}

function parseUniProtEvidenceInfo(evidences) {
  const list = Array.isArray(evidences) ? evidences : [];
  const pmids = [];
  let isExperimental = false;
  for (const ev of list) {
    const code = String(ev?.evidenceCode || "");
    if (EXPERIMENTAL_ECO_RE.test(code)) isExperimental = true;
    if (ev?.source === "PubMed" && ev?.id) {
      const tag = `pmid:${ev.id}`;
      if (!pmids.includes(tag)) pmids.push(tag);
    }
  }
  return {
    evidenceTier: isExperimental ? "experimental" : "unverified",
    pmids: pmids.slice(0, 4),
  };
}

function uniprotEntryToPayload(entry, releaseHeader = "") {
  const accession = String(entry?.primaryAccession || "").trim();
  const entryName = String(entry?.uniProtkbId || "").trim();
  const gene = String(entry?.genes?.[0]?.geneName?.value || entryName || accession).trim();
  const organism = String(entry?.organism?.scientificName || "Homo sapiens").trim();
  const fullName = String(entry?.proteinDescription?.recommendedName?.fullName?.value || "").trim();
  const releaseTag = /^[0-9]{4}_[0-9]{2}$/.test(String(releaseHeader || "").trim())
    ? String(releaseHeader).trim()
    : "";

  const out = [`# ${gene} (${accession}${entryName ? `, ${entryName}` : ""}), ${organism}`];
  if (fullName) out.push(fullName);

  const subLines = [];
  const rawEntries = [];
  for (const comment of Array.isArray(entry?.comments) ? entry.comments : []) {
    if (comment?.commentType !== "SUBCELLULAR LOCATION") continue;
    const molPrefix = comment.molecule ? `[molecule: ${comment.molecule}] ` : "";
    for (const loc of Array.isArray(comment.subcellularLocations) ? comment.subcellularLocations : []) {
      const val = String(loc?.location?.value || "").trim();
      if (!val) continue;
      const ev = parseUniProtEvidenceInfo(loc?.location?.evidences);
      const suffix = formatUniProtEvidenceSuffix(loc?.location?.evidences);
      subLines.push(`- ${molPrefix}${val}. ${suffix}`);
      rawEntries.push({
        section: "subcellular",
        text: `${molPrefix}${val}`,
        rawQuote: val,
        evidenceTier: ev.evidenceTier,
        pmids: ev.pmids,
        goTerms: [],
      });
    }
    for (const noteText of Array.isArray(comment.note?.texts) ? comment.note.texts : []) {
      const val = String(noteText?.value || "").trim();
      if (!val) continue;
      const ev = parseUniProtEvidenceInfo(noteText?.evidences);
      const suffix = formatUniProtEvidenceSuffix(noteText?.evidences);
      subLines.push(`- ${molPrefix}Note: ${val}. ${suffix}`);
      rawEntries.push({
        section: "subcellular",
        text: `${molPrefix}Note: ${val}`,
        rawQuote: val,
        evidenceTier: ev.evidenceTier,
        pmids: ev.pmids,
        goTerms: [],
      });
    }
  }

  const goLines = [];
  for (const xref of Array.isArray(entry?.uniProtKBCrossReferences) ? entry.uniProtKBCrossReferences : []) {
    if (xref?.database !== "GO" || !xref?.id) continue;
    const props = Array.isArray(xref.properties) ? xref.properties : [];
    const termProp = String(props.find((p) => p?.key === "GoTerm")?.value || "");
    if (!termProp.startsWith("C:")) continue;
    const termName = termProp.slice(2).trim();
    const evProp = String(props.find((p) => p?.key === "GoEvidenceType")?.value || "").trim();
    const pmids = (Array.isArray(xref.evidences) ? xref.evidences : [])
      .filter((e) => e?.source === "PubMed" && e?.id)
      .map((e) => `pmid:${e.id}`);
    const pmidSuffix = pmids.length > 0 ? ` [${pmids.slice(0, 3).join(", ")}]` : "";
    goLines.push(`- ${termName} (${xref.id}), ${evProp || "UniProt"}${pmidSuffix}`);
    const isExpGo = EXPERIMENTAL_GO_CODE_RE.test(evProp) && !NON_EXPERIMENTAL_GO_CODE_RE.test(evProp);
    rawEntries.push({
      section: "go",
      text: `${termName} (${xref.id})`,
      rawQuote: termProp,
      evidenceTier: isExpGo ? "experimental" : "unverified",
      pmids: pmids.slice(0, 3),
      goTerms: [xref.id],
    });
  }

  if (subLines.length > 0) {
    out.push("", "Subcellular location", ...subLines.slice(0, 24));
  }
  if (goLines.length > 0) {
    out.push("", "GO cellular component", ...goLines.slice(0, 24));
  }
  out.push(
    "",
    releaseTag
      ? `Source: https://www.uniprot.org/uniprotkb/${accession}/entry. Protein data from UniProtKB/Swiss-Prot release ${releaseTag}.`
      : `Source: https://www.uniprot.org/uniprotkb/${accession}/entry. Protein data from UniProtKB/Swiss-Prot.`,
  );
  return {
    uniprotMarkdown: out.join("\n"),
    rawEntries,
    releaseTag,
  };
}

/**
 * Fetches live reviewed human Swiss-Prot protein annotations directly from the public UniProtKB REST API (CC BY 4.0, 0 API keys).
 *
 * @param {string} rawTarget
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number }} [options]
 */
export async function fetchUniProtMarkdown(
  rawTarget,
  { fetchImpl = globalThis.fetch, timeoutMs = 12000 } = {},
) {
  const clean = String(rawTarget || "")
    .trim()
    .replace(/^protein:/i, "")
    .trim();
  if (!clean || !/^[A-Za-z0-9_-]{2,24}$/.test(clean)) {
    const err = new Error(`Invalid protein symbol or UniProt accession "${rawTarget}".`);
    err.status = 400;
    throw err;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const upper = clean.toUpperCase();
    const isAccession = UNIPROT_ACCESSION_RE.test(upper);
    const searchEndpoint = `https://rest.uniprot.org/uniprotkb/search?query=(gene_exact:${encodeURIComponent(upper)}+OR+id:${encodeURIComponent(upper)})+AND+(reviewed:true)+AND+(organism_id:9606)&format=json&size=10`;
    const directEndpoint = `https://rest.uniprot.org/uniprotkb/${encodeURIComponent(upper)}.json`;

    const fetchJson = (url) =>
      fetchImpl(url, {
        method: "GET",
        headers: { Accept: "application/json", "User-Agent": "OpenCutaway/0.2" },
        signal: controller.signal,
      });

    let res = await fetchJson(isAccession ? directEndpoint : searchEndpoint);
    let usedSearch = !isAccession;

    // Accession-shaped human gene symbols (e.g. P2RY12) 404/400 on direct accession lookup -> fall back to reviewed human gene search
    if (isAccession && (res.status === 404 || res.status === 400)) {
      res = await fetchJson(searchEndpoint);
      usedSearch = true;
    }

    if (res.status === 404) {
      const err = new Error(`No reviewed human UniProtKB/Swiss-Prot entry found for "${clean}".`);
      err.status = 422;
      throw err;
    }
    if (!res.ok) {
      const err = new Error(`UniProtKB REST API returned HTTP ${res.status} for "${clean}".`);
      err.status = res.status >= 400 && res.status < 500 ? 422 : 502;
      throw err;
    }

    const releaseHeader = res.headers?.get?.("x-uniprot-release")?.trim() || "";
    const payload = await res.json();
    let entry = null;
    if (!usedSearch) {
      entry = payload?.primaryAccession ? payload : null;
    } else {
      const humanList = (Array.isArray(payload?.results) ? payload.results : []).filter(
        (r) => r?.organism?.taxonId === 9606,
      );
      // Rank exact primary gene name or UniProt entry ID strictly ahead of synonym hits (e.g. MST1 vs STK4)
      entry =
        humanList.find((r) => String(r?.genes?.[0]?.geneName?.value || "").toUpperCase() === upper) ||
        humanList.find((r) => String(r?.uniProtkbId || "").toUpperCase() === upper) ||
        humanList.find((r) =>
          (Array.isArray(r?.genes) ? r.genes : []).some(
            (g) => String(g?.geneName?.value || "").toUpperCase() === upper,
          ),
        ) ||
        humanList[0] ||
        null;
    }
    if (!entry || !entry.primaryAccession) {
      const err = new Error(`No reviewed human (Homo sapiens) UniProtKB/Swiss-Prot entry matches "${clean}".`);
      err.status = 422;
      throw err;
    }
    const entryType = String(entry.entryType || "");
    if (!/reviewed\s*\(Swiss-Prot\)/i.test(entryType) || /unreviewed|TrEMBL/i.test(entryType)) {
      const err = new Error(
        `UniProtKB record "${entry.primaryAccession}" is unreviewed (${entryType || "unknown entryType"}); OpenCutaway requires reviewed Swiss-Prot entries.`,
      );
      err.status = 422;
      throw err;
    }
    if (entry.organism?.taxonId !== 9606) {
      const orgName = entry.organism?.scientificName || `taxon ${entry.organism?.taxonId ?? "unknown"}`;
      const err = new Error(
        `UniProtKB record "${entry.primaryAccession}" belongs to ${orgName}; OpenCutaway live protein mode requires reviewed human (Homo sapiens) Swiss-Prot entries.`,
      );
      err.status = 422;
      throw err;
    }
    const formatted = uniprotEntryToPayload(entry, releaseHeader);
    return {
      protein: clean,
      accession: entry.primaryAccession,
      uniprotMarkdown: formatted.uniprotMarkdown,
      rawEntries: formatted.rawEntries,
      releaseTag: formatted.releaseTag,
      observedAt: new Date().toISOString(),
    };
  } catch (err) {
    if (err?.name === "AbortError") {
      const timeoutErr = new Error(`UniProtKB lookup timed out after ${timeoutMs}ms.`);
      timeoutErr.status = 504;
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Best-effort public GitHub repository metadata lookup (returns null on rate limit or non-GitHub response).
 *
 * @param {string} repoSlug
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number }} [options]
 */
export async function fetchGithubRepoMeta(
  repoSlug,
  { fetchImpl = globalThis.fetch, timeoutMs = 3000 } = {},
) {
  if (!isGithubOwnerRepoSlug(repoSlug) || typeof fetchImpl !== "function") {
    return null;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`https://api.github.com/repos/${repoSlug}`, {
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "OpenCutaway/0.2",
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || typeof data !== "object" || typeof data.stargazers_count !== "number") {
      return null;
    }
    return {
      source: "github-api",
      full_name: data.full_name || repoSlug,
      description: data.description || "",
      stars: data.stargazers_count,
      forks: typeof data.forks_count === "number" ? data.forks_count : null,
      language: data.language || "",
      license: data.license?.spdx_id || data.license?.name || "",
      pushed_at: data.pushed_at || "",
      homepage: data.homepage || "",
      topics: Array.isArray(data.topics) ? data.topics : [],
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
