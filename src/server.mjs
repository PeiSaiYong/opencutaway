import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkerHandler } from "./worker.mjs";

const PUBLIC_DIR = path.resolve(fileURLToPath(new URL("../public", import.meta.url)));
const MAX_REQUEST_BODY_BYTES = 65536;

const MIME_TYPES = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
});

function createStaticAssetsBinding(publicDir = PUBLIC_DIR) {
  return {
    async fetch(request) {
      const url = new URL(request.url);
      let decodedPath;
      try {
        decodedPath = decodeURIComponent(url.pathname);
      } catch {
        return new Response("Bad request path", { status: 400 });
      }

      const relPath = decodedPath === "/" ? "index.html" : decodedPath.replace(/^\/+/, "");
      const candidate = path.resolve(publicDir, relPath);

      if (candidate !== publicDir && !candidate.startsWith(`${publicDir}${path.sep}`)) {
        return new Response("Forbidden", { status: 403 });
      }

      let filePath = candidate;
      try {
        const info = await stat(filePath);
        if (info.isDirectory()) {
          filePath = path.join(filePath, "index.html");
        }
        const bytes = await readFile(filePath);
        const ext = path.extname(filePath).toLowerCase();
        const contentType = MIME_TYPES[ext] || "application/octet-stream";
        return new Response(bytes, {
          status: 200,
          headers: {
            "Content-Type": contentType,
            "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=60",
          },
        });
      } catch {
        return new Response("Not Found", {
          status: 404,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }
    },
  };
}

function readNodeRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    function onData(chunk) {
      if (settled) {
        return;
      }
      totalBytes += chunk.length;
      if (totalBytes > MAX_REQUEST_BODY_BYTES) {
        settled = true;
        req.off("data", onData);
        req.off("end", onEnd);
        req.off("error", onError);
        req.pause();
        const err = new Error(`Request body exceeds maximum allowed size (${MAX_REQUEST_BODY_BYTES} bytes)`);
        err.status = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    }

    function onEnd() {
      if (settled) {
        return;
      }
      settled = true;
      resolve(Buffer.concat(chunks));
    }

    function onError(err) {
      if (settled) {
        return;
      }
      settled = true;
      reject(err);
    }

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
  });
}

/**
 * Starts the local Node.js loopback HTTP server serving /public and the OpenCutaway Worker API.
 *
 * @param {number} [port=8788]
 * @param {string} [host="127.0.0.1"]
 * @param {{ fetchImpl?: typeof fetch, publicDir?: string }} [options]
 * @returns {Promise<{ server: http.Server, port: number, url: string, close: () => Promise<void> }>}
 */
export async function startLocalServer(port = 8788, host = "127.0.0.1", options = {}) {
  const assets = createStaticAssetsBinding(options.publicDir || PUBLIC_DIR);
  const workerHandler = createWorkerHandler({ fetchImpl: options.fetchImpl });

  const server = http.createServer(async (req, res) => {
    try {
      const origin = `http://${req.headers.host || `${host}:${port}`}`;
      const targetUrl = new URL(req.url || "/", origin);
      const method = (req.method || "GET").toUpperCase();

      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (value === undefined) continue;
        if (Array.isArray(value)) {
          value.forEach((v) => headers.append(key, v));
        } else {
          headers.set(key, value);
        }
      }

      const hasBody = method !== "GET" && method !== "HEAD";
      const bodyBuffer = hasBody ? await readNodeRequestBody(req) : undefined;
      const webRequest = new Request(targetUrl.toString(), {
        method,
        headers,
        body: hasBody && bodyBuffer.length > 0 ? bodyBuffer : undefined,
      });

      const webResponse = await workerHandler(webRequest, { ASSETS: assets });
      const responseHeaders = {};
      webResponse.headers.forEach((value, key) => {
        responseHeaders[key] = value;
      });
      res.writeHead(webResponse.status, responseHeaders);

      if (method === "HEAD") {
        res.end();
        return;
      }

      const arrayBuffer = await webResponse.arrayBuffer();
      res.end(Buffer.from(arrayBuffer));
    } catch (err) {
      const status = err?.status || 500;
      const errHeaders = {
        "Content-Type": "application/json; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      };
      if (status === 413) {
        errHeaders.Connection = "close";
      }
      res.writeHead(status, errHeaders);
      res.end(JSON.stringify({ error: err?.message || "Internal server error" }));
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  const url = `http://${host}:${actualPort}`;

  async function close() {
    if (typeof server.closeAllConnections === "function") {
      server.closeAllConnections();
    }
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }

  return { server, port: actualPort, url, close };
}

const isDirectEntry =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  const port = Number(process.env.PORT || 8788);
  const host = process.env.HOST || "127.0.0.1";
  const instance = await startLocalServer(port, host);
  process.stdout.write(`OpenCutaway studio running at ${instance.url}\n`);
  const shutdown = async () => {
    await instance.close();
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}
