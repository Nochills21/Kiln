/*
 * Kiln is a web app, so the installable app is the same app: a manifest and a
 * service worker let it be installed on Windows, macOS, Android and iOS from
 * the browser that already runs it. Registration stays on secure origins (and
 * loopback, for development) and never blocks the page.
 */
(() => {
  if (!("serviceWorker" in navigator)) return;
  const host = location.hostname;
  const secure =
    location.protocol === "https:" ||
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]";
  if (!secure) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/sw.js", { scope: "/", updateViaCache: "none" })
      .catch(() => {
        /* Installing is a bonus; the site works without it. */
      });
  });
})();
