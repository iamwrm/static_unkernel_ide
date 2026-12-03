/**
 * Lightweight Cloudflare Worker CORS / CORP proxy for Static Unkernel IDE on GitHub Pages.
 *
 * Why this exists:
 * - GitHub Pages sites with COEP (`require-corp`) require cross-origin assets to return
 *   `Access-Control-Allow-Origin` and `Cross-Origin-Resource-Policy: cross-origin`.
 * - GitHub Release downloads (`github.com/.../releases/download/...` -> `objects.githubusercontent.com`)
 *   do NOT send CORS or CORP headers.
 * - Optional proxying of `api.github.com` is also supported for networks where GitHub API needs a proxy.
 *
 * Usage:
 *   GET https://<your-worker>.workers.dev/?url=https%3A%2F%2Fgithub.com%2F...
 *   or for GitHub API:
 *   GET/POST/PATCH https://<your-worker>.workers.dev/repos/owner/repo/...
 */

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

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    const reqUrl = new URL(request.url);
    const targetParam = reqUrl.searchParams.get("url");

    let targetUrl;
    if (targetParam) {
      try {
        targetUrl = new URL(targetParam);
      } catch {
        return new Response("Invalid target url", {
          status: 400,
          headers: corsHeaders(),
        });
      }
    } else if (reqUrl.pathname.startsWith("/repos/") || reqUrl.pathname.startsWith("/user")) {
      targetUrl = new URL(`https://api.github.com${reqUrl.pathname}${reqUrl.search}`);
    } else {
      return new Response(
        JSON.stringify({
          service: "static-unkernel-ide-github-proxy",
          usage: [
            "/?url=<encoded-github-release-or-api-url>",
            "/repos/<owner>/<repo>/...",
          ],
          allowedHosts: Array.from(ALLOWED_HOSTS),
        }),
        {
          status: 200,
          headers: corsHeaders({ "Content-Type": "application/json" }),
        }
      );
    }

    if (targetUrl.protocol !== "https:" || !ALLOWED_HOSTS.has(targetUrl.hostname)) {
      return new Response(`Host not allowed: ${targetUrl.hostname}`, {
        status: 403,
        headers: corsHeaders(),
      });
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
      const val = request.headers.get(key);
      if (val) upstreamHeaders.set(key, val);
    }
    upstreamHeaders.set("User-Agent", "static-unkernel-ide-proxy/1.0");

    const upstreamResp = await fetch(targetUrl.toString(), {
      method: request.method,
      headers: upstreamHeaders,
      body:
        request.method === "GET" || request.method === "HEAD"
          ? undefined
          : request.body,
      redirect: "follow",
    });

    const outHeaders = new Headers(upstreamResp.headers);
    for (const [k, v] of Object.entries(corsHeaders())) {
      outHeaders.set(k, v);
    }

    return new Response(upstreamResp.body, {
      status: upstreamResp.status,
      statusText: upstreamResp.statusText,
      headers: outHeaders,
    });
  },
};
