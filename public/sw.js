/*
 * Offline shell for the installed app.
 *
 * Kiln keeps its weights, chats and memory on the device, so the installed app
 * should still open when the network is gone. The shell (studio page, styles,
 * scripts, fonts) is cached on install and every same-origin file is network-
 * first with the cache as the offline fallback: serving a cached stylesheet
 * next to fresh HTML is how an app ends up half-deployed. API answers are
 * never cached at all; they belong to the live Worker.
 */
const VERSION = "kiln-shell-v1";
const SHELL_CACHE = VERSION + "-shell";
const RUNTIME_CACHE = VERSION + "-runtime";

const SHELL = [
  "/app",
  "/styles.css",
  "/inspector.css",
  "/preview/kiln-preview.css",
  "/app.js",
  "/pwa.js",
  "/account-storage.js",
  "/device-memory.js",
  "/learning.js",
  "/research-learning.js",
  "/suggestion-picking.js",
  "/embed-worker.js",
  "/manifest.webmanifest",
  "/fonts/archivo-latin-var.woff2",
  "/fonts/manrope-latin-var.woff2",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      // One missing file must not fail the whole install.
      await Promise.allSettled(SHELL.map((url) => cache.add(url)));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((key) => !key.startsWith(VERSION)).map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Live data, never from a cache that outlives a deployment.
  if (url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const fresh = await fetch(request);
          const cache = await caches.open(RUNTIME_CACHE);
          cache.put(request, fresh.clone());
          return fresh;
        } catch {
          return (
            (await caches.match(request)) ||
            (await caches.match("/app")) ||
            Response.error()
          );
        }
      })(),
    );
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(RUNTIME_CACHE);
      try {
        const fresh = await fetch(request);
        if (fresh.ok) cache.put(request, fresh.clone());
        return fresh;
      } catch {
        return (
          (await cache.match(request)) ||
          (await caches.match(request)) ||
          Response.error()
        );
      }
    })(),
  );
});
