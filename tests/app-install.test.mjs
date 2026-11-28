import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const manifest = JSON.parse(read("public/manifest.webmanifest"));

test("the manifest describes an installable app that opens the studio", () => {
  assert.equal(manifest.start_url, "/app");
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.display, "standalone");
  assert.ok(manifest.name && manifest.short_name, "installed name and short name");
  assert.match(manifest.background_color, /^#[0-9a-f]{6}$/i);
  assert.match(manifest.theme_color, /^#[0-9a-f]{6}$/i);
});

test("the manifest ships the icon sizes each platform asks for", () => {
  const sizes = manifest.icons.map((icon) => icon.sizes);
  assert.ok(sizes.includes("192x192"), "Chrome install prompt");
  assert.ok(sizes.includes("512x512"), "splash screens");
  assert.ok(
    manifest.icons.some((icon) => icon.purpose === "maskable"),
    "Android adaptive icons need a maskable icon",
  );
});

test("every declared icon is a real PNG of the size it claims", () => {
  for (const icon of manifest.icons) {
    if (!icon.src.endsWith(".png")) continue;
    const file = new URL(`public${icon.src}`, root);
    assert.ok(statSync(file).size > 0, `${icon.src} exists`);
    const bytes = readFileSync(file);
    assert.deepEqual(
      [...bytes.subarray(0, 8)],
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      `${icon.src} is a PNG`,
    );
    const [width, height] = icon.sizes.split("x").map(Number);
    assert.equal(bytes.readUInt32BE(16), width, `${icon.src} width`);
    assert.equal(bytes.readUInt32BE(20), height, `${icon.src} height`);
  }
});

test("the service worker caches the shell but never the API", () => {
  const sw = read("public/sw.js");
  assert.match(sw, /"\/app"/, "the studio page is part of the shell");
  assert.match(sw, /pathname\.startsWith\("\/api\/"\)/, "API answers stay live");
  assert.match(sw, /addEventListener\("install"/);
  assert.match(sw, /addEventListener\("fetch"/);
});

test("every page links the manifest, the iOS icon and the registration", () => {
  for (const page of ["landing", "index", "home", "memories", "settings"]) {
    const html = read(`public/${page}.html`);
    assert.match(html, /rel="manifest" href="\/manifest\.webmanifest"/, `${page} manifest`);
    assert.match(html, /rel="apple-touch-icon"/, `${page} iOS icon`);
    assert.match(html, /src="\/pwa\.js"/, `${page} registration`);
  }
});

test("the shell caches every file the app pages load", () => {
  const sw = read("public/sw.js");
  const declared = new Set([...sw.matchAll(/^\s+"(\/[^"]+)",$/gm)].map((match) => match[1]));

  const needed = new Set();
  for (const page of ["index", "home", "memories", "settings"]) {
    const html = read(`public/${page}.html`);
    for (const match of html.matchAll(/<script\b[^>]*\bsrc="(\/[^"]+)"/gs)) needed.add(match[1]);
    for (const match of html.matchAll(/<link\b[^>]*\bhref="(\/[^"]+)"/gs)) needed.add(match[1]);
  }
  // Modules those files import, plus the worker the studio starts.
  for (const file of ["public/app.js", "public/embed-worker.js", "public/preview/kiln-preview.js", "public/site.js"]) {
    const source = read(file);
    for (const match of source.matchAll(/\bfrom\s+["'](\/[^"']+)["']/g)) needed.add(match[1]);
    for (const match of source.matchAll(/new Worker\(\s*["'](\/[^"']+)["']/g)) needed.add(match[1]);
  }

  for (const url of needed) {
    assert.ok(declared.has(url), `${url} is precached by the service worker`);
  }
});

test("registration is limited to secure origins", () => {
  const pwa = read("public/pwa.js");
  assert.match(pwa, /"serviceWorker" in navigator/);
  assert.match(pwa, /location\.protocol === "https:"/);
  assert.match(pwa, /127\.0\.0\.1/);
});
