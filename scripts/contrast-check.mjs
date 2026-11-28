// WCAG contrast for every text colour the studio uses against the surfaces it
// puts them on. Fails when body-size text drops under 4.5:1 and when large text
// or UI borders drop under 3:1.
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

function tokens(block) {
  const found = {};
  for (const match of block.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-f]{3,8})\b/gi)) found[match[1]] = match[2];
  return found;
}

const rootBlock = css.slice(css.indexOf(':root {'), css.indexOf('}', css.indexOf(':root {')));
const light = tokens(rootBlock);
const inkStart = css.indexOf(':root[data-theme="ink"] {');
const inkBlock = css.slice(inkStart, css.indexOf('}', inkStart));
const dark = { ...light, ...tokens(inkBlock) };

const rgb = (hex) => {
  const value = hex.replace('#', '');
  const full = value.length === 3 ? [...value].map((c) => c + c).join('') : value.slice(0, 6);
  return [0, 2, 4].map((offset) => parseInt(full.slice(offset, offset + 2), 16) / 255);
};

const luminance = (hex) =>
  rgb(hex)
    .map((channel) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4))
    .reduce((total, channel, index) => total + channel * [0.2126, 0.7152, 0.0722][index], 0);

const ratio = (a, b) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
};

const pairs = [
  ['ink', 'paper', 4.5],
  ['ink', 'surface', 4.5],
  ['ink-2', 'paper', 4.5],
  ['ink-2', 'surface', 4.5],
  ['ink-3', 'paper', 4.5],
  ['ink-3', 'surface', 4.5],
  ['ink-3', 'wash', 4.5],
  // The muted meta line also sits on the selected model's tint, not just paper.
  ['ink-3', 'signal-wash', 4.5],
  ['signal', 'paper', 4.5],
  ['signal', 'surface', 4.5],
  ['danger', 'paper', 4.5],
  ['danger', 'danger-wash', 4.5],
  ['ink', 'wash', 4.5],
  ['rule-strong', 'paper', 3.0],
];

let failed = 0;
for (const [themeName, theme] of [['light', light], ['dark', dark]]) {
  console.log(`— ${themeName}`);
  for (const [fg, bg, minimum] of pairs) {
    if (!theme[fg] || !theme[bg]) continue;
    const value = ratio(theme[fg], theme[bg]);
    const ok = value >= minimum;
    if (!ok) failed += 1;
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${fg} on ${bg}: ${value.toFixed(2)} (needs ${minimum})`);
  }
}
process.exit(failed ? 1 : 0);
