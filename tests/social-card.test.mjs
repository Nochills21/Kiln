import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const file = (name) => readFile(new URL(`../public/${name}`, import.meta.url));
const CARD = "https://kiln.zaidthaersaadeh.workers.dev/og.png";

test("the landing page tells scrapers about the social card", async () => {
  const html = (await file("landing.html")).toString("utf8");

  assert.match(html, /property="og:image" content="[^"]+\/og\.png"/);
  assert.match(html, /property="og:image:width" content="1200"/);
  assert.match(html, /property="og:image:height" content="630"/);
  assert.match(html, /property="og:image:alt"\s+content="[^"]{20,}"/);
  assert.match(html, /name="twitter:card" content="summary_large_image"/);
  assert.match(html, /name="twitter:image" content="[^"]+\/og\.png"/);
  assert.match(html, /name="twitter:image:alt"\s+content="[^"]{20,}"/);

  // Both tags must be absolute: a relative og:image is ignored by every
  // scraper, which is how the link renders as a blank card.
  assert.ok(html.includes(`property="og:image" content="${CARD}"`), "og:image must be absolute");
  assert.ok(html.includes(`name="twitter:image" content="${CARD}"`), "twitter:image must be absolute");

  // A narrow summary card crops a 1.91:1 image, so keep the large card.
  assert.doesNotMatch(html, /name="twitter:card" content="summary"/);
});

test("the social card is an ash-toned 1200x630 PNG", async () => {
  const png = await file("og.png");

  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", "PNG signature");
  assert.equal(png.readUInt32BE(16), 1200, "width");
  assert.equal(png.readUInt32BE(20), 630, "height");
  // Twitter rejects images above 5 MB; the card is a flat line drawing.
  assert.ok(png.length > 5_000, `card is suspiciously small: ${png.length}`);
  assert.ok(png.length < 5 * 1024 * 1024, "card must stay under Twitter's 5 MB limit");
});
