/*
 * Renders public/og.png, the social card the landing page points og:image and
 * twitter:image at. Same ash ground, ink type and cobalt fire as the page, so a
 * shared link looks like the site instead of a blank card.
 *
 * The page is drawn in a real browser because the headline is set in Archivo;
 * the PNG is committed, so a release does not need Chrome.
 *
 *   node scripts/make-og-image.mjs
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const WIDTH = 1200;
const HEIGHT = 630;
const OUT = "public/og.png";
const FONT = pathToFileURL(path.resolve("public/fonts/archivo-latin-var.woff2")).href;

const HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  @font-face {
    font-family: "Archivo";
    src: url("${FONT}") format("woff2");
    font-weight: 400 700;
    font-style: normal;
  }
  :root {
    --ground: #e7e7e1;
    --plate: #f2f1ec;
    --ink: #16181b;
    --muted: #565c62;
    --rule: #c3c3ba;
    --glaze: #1f3a8a;
  }
  * { box-sizing: border-box; margin: 0; }
  body {
    width: ${WIDTH}px;
    height: ${HEIGHT}px;
    background: var(--ground);
    color: var(--ink);
    font-family: "Archivo", "Helvetica Neue", Arial, sans-serif;
    display: grid;
    grid-template-columns: 1fr 432px;
    gap: 56px;
    padding: 64px 72px 60px;
    align-items: stretch;
  }
  .copy { display: flex; flex-direction: column; }
  .brand {
    display: flex;
    align-items: center;
    gap: 12px;
    font-size: 26px;
    font-weight: 700;
    letter-spacing: -0.02em;
  }
  .brand i {
    width: 14px;
    height: 14px;
    background: var(--glaze);
    border-radius: 3px;
    display: block;
  }
  h1 {
    margin-top: auto;
    font-size: 62px;
    line-height: 1.02;
    letter-spacing: -0.035em;
    font-weight: 700;
    max-width: 15ch;
  }
  .foot { margin-top: 34px; }
  .foot .bar {
    width: 72px;
    height: 3px;
    background: var(--glaze);
  }
  .foot p {
    margin-top: 16px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 15px;
    line-height: 1.5;
    color: var(--muted);
    letter-spacing: 0.01em;
  }
  .plate {
    background: var(--plate);
    border: 1px solid var(--rule);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 44px;
  }
  svg { width: 100%; height: auto; }
  .k-line {
    fill: none;
    stroke: var(--ink);
    stroke-width: 2.4;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .k-flame { fill: var(--glaze); }
</style>
</head>
<body>
  <div class="copy">
    <div class="brand"><i></i>kiln</div>
    <h1>A language model that lives in your repository.</h1>
    <div class="foot">
      <div class="bar"></div>
      <p>Kiln-1 · local weights · no teacher at request time</p>
    </div>
  </div>
  <div class="plate">
    <svg viewBox="0 0 280 300" role="img" aria-label="Cross-section of a kiln">
      <path class="k-line" d="M40 268V150a100 100 0 0 1 200 0v118" />
      <path class="k-line" d="M28 268h224" />
      <path class="k-line" d="M66 268V154a74 74 0 0 1 148 0v114" />
      <path class="k-line" d="M66 196h148M66 232h148" />
      <path class="k-line" d="M96 170h44M150 170h44M96 214h44M150 214h44" />
      <path class="k-line" d="M126 54V22h34v32" />
      <path class="k-flame" d="M140 262c-14-10-18-24-10-34 4 8 8 10 10 6 2 10 12 12 12 20 0 4-4 8-12 8Z" />
      <path class="k-line" d="M40 268h-12M240 268h12" />
    </svg>
  </div>
</body>
</html>`;

async function render() {
  const attempts = [];
  for (const channel of [...new Set([process.env.KILN_BROWSER_CHANNEL, "chrome", "msedge"].filter(Boolean))]) {
    let browser;
    try {
      browser = await chromium.launch({ channel, headless: true, timeout: 20_000 });
    } catch (error) {
      attempts.push(`${channel}: ${String(error.message).split("\n")[0]}`);
      continue;
    }
    try {
      const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
      await page.setContent(HTML, { waitUntil: "load" });
      await page.evaluate(() => document.fonts.ready);
      const png = await page.screenshot({ type: "png", clip: { x: 0, y: 0, width: WIDTH, height: HEIGHT } });
      await mkdir(path.dirname(OUT), { recursive: true });
      await writeFile(OUT, png);
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        scrollHeight: document.documentElement.scrollHeight,
      }));
      return { channel, bytes: png.length, overflow };
    } finally {
      await browser.close();
    }
  }
  throw new Error(`No browser for the social card render:\n${attempts.join("\n")}`);
}

const result = await render();
console.log(
  `og image: ${OUT} · ${WIDTH}x${HEIGHT} · ${(result.bytes / 1024).toFixed(0)} KiB · ${result.channel} · ` +
    `document ${result.overflow.scrollWidth}x${result.overflow.scrollHeight}`,
);
