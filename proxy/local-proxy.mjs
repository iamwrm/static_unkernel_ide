#!/usr/bin/env node
/**
 * Zero-dependency local CORS / CORP / Private-Network-Access proxy for Static Unkernel IDE.
 *
 * Run:
 *   node proxy/local-proxy.mjs
 *
 * Then in the IDE Settings:
 *   - Image / Release CORS Proxy URL: http://127.0.0.1:8787/?url=
 *   - GitHub API Proxy URL (optional): http://127.0.0.1:8787
 */

import http from "node:http";
import { Readable } from "node:stream";

const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT || 8787);

const ALLOWED_HOSTS = new Set([
  "github.com",
  "api.github.com",
  "raw.githubusercontent.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);

function corsHeaders(extra = {}) {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Private-Network": "true",
    "Access-Control-Allow-Methods": "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Authorization, Content-Type, Accept, Range, If-Match, If-None-Match, X-GitHub-Api-Version",
    "Access-Control-Expose-Headers":
      "Content-Length, Content-Range, Accept-Ranges, ETag, X-RateLimit-Remaining",
    "Cross-Origin-Resource-Policy": "cross-origin",
    ...extra,
  };
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "OPTIONS") {
      res.writeHead(204, corsHeaders());
      res.end();
      return;
    }

    const reqUrl = new URL(req.url || "/", `http://${HOST}:${PORT}`);
    const targetParam = reqUrl.searchParams.get("url");

    let targetUrl;
    if (targetParam) {
      try {
        targetUrl = new URL(targetParam);
      } catch {
        res.writeHead(400, corsHeaders({ "Content-Type": "text/plain" }));
        res.end("Invalid target url");
        return;
      }
    } else if (
      reqUrl.pathname.startsWith("/repos/") ||
      reqUrl.pathname.startsWith("/user")
    ) {
      targetUrl = new URL(`https://api.github.com${reqUrl.pathname}${reqUrl.search}`);
    } else {
      res.writeHead(200, corsHeaders({ "Content-Type": "application/json" }));
      res.end(
        JSON.stringify({
          service: "static-unkernel-ide-local-proxy",
          listen: `http://${HOST}:${PORT}`,
          usage: [
            `http://${HOST}:${PORT}/?url=<encoded-github-release-or-api-url>`,
            `http://${HOST}:${PORT}/repos/<owner>/<repo>/...`,
          ],
          allowedHosts: Array.from(ALLOWED_HOSTS),
        })
      );
      return;
    }

    if (targetUrl.protocol !== "https:" || !ALLOWED_HOSTS.has(targetUrl.hostname)) {
      res.writeHead(403, corsHeaders({ "Content-Type": "text/plain" }));
      res.end(`Host not allowed: ${targetUrl.hostname}`);
      return;
    }

    const upstreamHeaders = new Headers();
    for (const key of [
      "authorization",
      "accept",
      "content-type",
      "range",
      "if-none-match",
      "if-match",
      "x-github-api-version",
    ]) {
      const val = req.headers[key];
      if (typeof val === "string") upstreamHeaders.set(key, val);
    }
    upstreamHeaders.set("User-Agent", "static-unkernel-ide-local-proxy/1.0");

    let body;
    if (req.method !== "GET" && req.method !== "HEAD") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      body = Buffer.concat(chunks);
    }

    const upstreamResp = await fetch(targetUrl.toString(), {
      method: req.method,
      headers: upstreamHeaders,
      body,
      redirect: "follow",
    });

    const outHeaders = {};
    for (const [k, v] of upstreamResp.headers.entries()) {
      const lower = k.toLowerCase();
      // Skip hop-by-hop / encoding headers that Node handles or that conflict with streaming
      if (
        lower === "transfer-encoding" ||
        lower === "content-encoding" ||
        lower === "connection"
      ) {
        continue;
      }
      outHeaders[k] = v;
    }
    Object.assign(outHeaders, corsHeaders());

    res.writeHead(upstreamResp.status, outHeaders);

    if (req.method === "HEAD" || !upstreamResp.body) {
      res.end();
      return;
    }

    Readable.fromWeb(upstreamResp.body).pipe(res);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!res.headersSent) {
      res.writeHead(502, corsHeaders({ "Content-Type": "text/plain" }));
    }
    res.end(`Proxy error: ${msg}`);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[local-proxy] Listening on http://${HOST}:${PORT}`);
  console.log(`[local-proxy] Image Proxy URL: http://${HOST}:${PORT}/?url=`);
  console.log(`[local-proxy] API Proxy URL:   http://${HOST}:${PORT}`);
});
