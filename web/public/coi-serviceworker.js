/*! coi-serviceworker (minimal COOP/COEP injector for GitHub Pages) */
if (typeof window === "undefined") {
  self.addEventListener("install", () => self.skipWaiting());
  self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

  self.addEventListener("fetch", (event) => {
    const request = event.request;
    if (request.cache === "only-if-cached" && request.mode !== "same-origin") {
      return;
    }

    const url = new URL(request.url);
    // Only intercept same-origin requests so cross-origin GitHub API / proxy requests pass through cleanly
    if (url.origin !== self.location.origin) {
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
    if (window.crossOriginIsolated) {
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
