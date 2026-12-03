/*! coi-serviceworker + OPFS Range-enabled image server for Static Unkernel IDE */
if (typeof window === "undefined") {
  self.addEventListener("install", () => self.skipWaiting());
  self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

  async function serveOpfsImage(request, filename) {
    try {
      const root = await navigator.storage.getDirectory();
      const appDir = await root.getDirectoryHandle("unkernel-ide", { create: false });
      const modDir = await appDir.getDirectoryHandle("modules", { create: false });
      const fh = await modDir.getFileHandle(filename, { create: false });
      const file = await fh.getFile();
      const total = file.size;
      const etag = `"opfs-${filename}-${total}-${file.lastModified}"`;

      const baseHeaders = {
        "Content-Type": "application/octet-stream",
        "Accept-Ranges": "bytes",
        "ETag": etag,
        "Cross-Origin-Embedder-Policy": "require-corp",
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Resource-Policy": "cross-origin",
      };

      if (request.method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: { ...baseHeaders, "Content-Length": String(total) },
        });
      }

      const rangeHeader = request.headers.get("range");
      if (rangeHeader) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
        if (match) {
          let start = match[1] ? Number(match[1]) : 0;
          let end = match[2] ? Number(match[2]) : total - 1;
          if (!match[1] && match[2]) {
            start = Math.max(0, total - Number(match[2]));
            end = total - 1;
          }
          end = Math.min(end, total - 1);
          if (start > end || start >= total) {
            return new Response(null, {
              status: 416,
              headers: {
                ...baseHeaders,
                "Content-Range": `bytes */${total}`,
              },
            });
          }
          const slice = file.slice(start, end + 1);
          return new Response(slice, {
            status: 206,
            headers: {
              ...baseHeaders,
              "Content-Range": `bytes ${start}-${end}/${total}`,
              "Content-Length": String(end - start + 1),
            },
          });
        }
      }

      return new Response(file, {
        status: 200,
        headers: { ...baseHeaders, "Content-Length": String(total) },
      });
    } catch (err) {
      return new Response(`OPFS image not found: ${filename}`, {
        status: 404,
        headers: {
          "Cross-Origin-Resource-Policy": "cross-origin",
        },
      });
    }
  }

  self.addEventListener("fetch", (event) => {
    const request = event.request;
    if (request.cache === "only-if-cached" && request.mode !== "same-origin") {
      return;
    }

    const url = new URL(request.url);
    if (url.origin !== self.location.origin) {
      return;
    }

    // Serve cached OPFS .img files with full HTTP Range (206 Partial Content) support
    const opfsMatch = /\/__opfs_images__\/([^/]+)$/.exec(url.pathname);
    if (opfsMatch) {
      event.respondWith(serveOpfsImage(request, decodeURIComponent(opfsMatch[1])));
      return;
    }

    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.status === 0) {
            return response;
          }
          const newHeaders = new Headers(response.headers);
          newHeaders.set("Cross-Origin-Embedder-Policy", "require-corp");
          newHeaders.set("Cross-Origin-Opener-Policy", "same-origin");
          newHeaders.set("Cross-Origin-Resource-Policy", "cross-origin");

          return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers: newHeaders,
          });
        })
        .catch((err) => {
          console.error("[coi-serviceworker] fetch failed:", err);
          throw err;
        })
    );
  });
} else {
  (() => {
    if (window.crossOriginIsolated && navigator.serviceWorker?.controller) {
      return;
    }
    if (!window.isSecureContext || !("serviceWorker" in navigator)) {
      return;
    }
    const reloadKey = "coi_sw_reloaded";
    navigator.serviceWorker
      .register(new URL("./coi-serviceworker.js", window.location.href).href, {
        scope: "./",
      })
      .then((registration) => {
        registration.addEventListener("updatefound", () => {
          const worker = registration.installing;
          if (!worker) return;
          worker.addEventListener("statechange", () => {
            if (worker.state === "activated" && !window.crossOriginIsolated) {
              if (!sessionStorage.getItem(reloadKey)) {
                sessionStorage.setItem(reloadKey, "1");
                window.location.reload();
              }
            }
          });
        });

        if (registration.active && !navigator.serviceWorker.controller) {
          if (!sessionStorage.getItem(reloadKey)) {
            sessionStorage.setItem(reloadKey, "1");
            window.location.reload();
          }
        }
      })
      .catch((err) => {
        console.warn("[coi-serviceworker] registration failed:", err);
      });
  })();
}
