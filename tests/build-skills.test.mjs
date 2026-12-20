import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { BUILD_SKILLS, applyBuildSkills, buildGates, gateBuild, recommendSkills } from '../worker/build-skills.js';
import { createTemplates } from '../worker/templates.js';
import { createApps } from '../worker/apps.js';
import { builtReply } from '../worker/index.js';
import payload from '../worker/templates-data.js';

const pages = createTemplates(payload);
const apps = createApps();

/** Every brief the repository actually ships, so a regression shows up here. */
function shippedBriefs() {
  const briefs = new Set();
  for (const template of payload.templates || []) {
    for (const phrasing of template.phrasings || []) briefs.add(phrasing);
  }
  for (const file of ['../eval/briefs.json', '../eval/briefs-v2.json']) {
    // The legacy retrieval eval brief files were retired with the corpus.
    if (!fs.existsSync(new URL(file, import.meta.url))) continue;
    const { cases } = JSON.parse(fs.readFileSync(new URL(file, import.meta.url), 'utf8'));
    for (const entry of cases.filter((row) => row.domain === 'in')) briefs.add(entry.brief);
  }
  return [...briefs];
}

test('all three build skills run on every build', () => {
  const page = pages.match('Build me a landing page for a coffee shop');
  const built = applyBuildSkills({ html: page.html, brief: 'Build me a landing page for a coffee shop' });
  assert.deepEqual(Object.keys(built.skills).sort(), [...BUILD_SKILLS].sort());
  for (const skill of BUILD_SKILLS) {
    assert.equal(built.skills[skill].applied, true, `${skill} did not run`);
  }
});

test('every shipped brief builds a page that passes the whole ledger', () => {
  const failures = [];
  let built = 0;
  for (const brief of shippedBriefs()) {
    const page = pages.match(brief);
    const app = page ? null : apps.match(brief);
    if (!page && !app) continue;
    built += 1;
    const result = applyBuildSkills({ html: page ? page.html : app.html, brief });
    if (!result.ok) {
      failures.push(`${brief}: ${result.failed.map((gate) => `${gate.id} (${gate.detail})`).join(', ')}`);
    }
  }
  assert.ok(built >= 50, `only ${built} builds were exercised`);
  assert.deepEqual(failures, []);
});

test('the ledger catches placeholder copy the generator used to emit', () => {
  const stale = '<!doctype html><html lang="en"><head><title>x</title><meta name="viewport" content="width=device-width"></head><body><section id="a"><h2>About</h2><p>This section covers what the shop does.</p></section><style>:focus{outline:0}@media (prefers-reduced-motion: reduce){*{animation:none}}</style></body></html>';
  const gates = buildGates(stale);
  const placeholder = gates.find((gate) => gate.id === 'no-placeholder-copy');
  assert.equal(placeholder.ok, false);
  assert.match(placeholder.detail, /This section covers/);

  const slot = applyBuildSkills({ html: stale.replace('This section covers what the shop does.', '{{about}}') });
  assert.equal(slot.ok, false, 'an unfilled template slot must fail the ledger');
});

test('CSS braces are not mistaken for template slots', () => {
  const html = '<!doctype html><html lang="en"><head><title>x</title><meta name="viewport" content="width=device-width"><style>@media(max-width:720px){.a{color:red}}b:focus{outline:1px solid}@media (prefers-reduced-motion: reduce){*{animation:none}}</style></head><body><p>Real copy.</p></body></html>';
  const gates = buildGates(html);
  assert.equal(gates.find((gate) => gate.id === 'no-placeholder-copy').ok, true);
  assert.equal(gates.find((gate) => gate.id === 'balanced-structure').ok, true);
});

test('frontend-design repairs the generated-page tells and the accessibility floor', () => {
  const raw = '<!doctype html><html><head><title>T</title></head><body><style>.eyebrow{text-transform:uppercase;}</style><p class="meta">One · Two · Three</p><a href="#x">Read more →</a><a id="x"></a><nav><a href="#missing">Ghost</a></nav></body></html>';
  const built = applyBuildSkills({ html: raw });
  assert.match(built.html, /<html lang="en"/);
  assert.match(built.html, /<meta name="viewport"/);
  assert.match(built.html, /:focus-visible/);
  assert.match(built.html, /prefers-reduced-motion/);
  assert.doesNotMatch(built.html, /text-transform:\s*uppercase/i);
  assert.doesNotMatch(built.html, /→\s*<\/a>/);
  assert.doesNotMatch(built.html, / · /);
  assert.doesNotMatch(built.html, /href="#missing"/, 'a nav link with no target was left in place');
  assert.ok(built.skills['frontend-design'].repairs.length >= 4);
});

test('a dead nav link is retargeted to the section that names it', () => {
  const html = '<!doctype html><html lang="en"><head><title>T</title><meta name="viewport" content="width=device-width"><style>a:focus{outline:1px}@media (prefers-reduced-motion: reduce){*{}}</style></head><body><nav><a href="#about">About</a></nav><main><section id="brief-section-1"><h2>About</h2><p>Copy.</p></section></main></body></html>';
  const built = applyBuildSkills({ html });
  assert.match(built.html, /href="#brief-section-1">About</);
  assert.doesNotMatch(built.html, /href="#about"/);
});

test('find-skills recommends specialist skills from the brief', () => {
  assert.equal(recommendSkills('Build a dashboard for tracking expenses')[0].skill, 'data-tables');
  assert.ok(recommendSkills('Make a React admin panel').some((entry) => entry.skill === 'react-best-practices'));
  assert.ok(recommendSkills('an accessible site for screen readers').some((entry) => entry.skill === 'accessibility-audit'));
  assert.deepEqual(recommendSkills('hello').map((entry) => entry.skill), []);
});

test('gateBuild refuses to return HTML when the ledger still fails', () => {
  const page = pages.match('Build a website for a florist called Wild Stem.');
  // "Your site" is taught-template filler, which no mechanical pass may invent
  // its way out of.
  const broken = page.html.replace('<h1>Wild Stem</h1>', '<h1>Your site</h1>');
  const built = gateBuild({ html: broken, brief: 'Build a website for a florist called Wild Stem.' });

  assert.equal(built.ok, false);
  assert.equal(built.html, null, 'a failing build must not hand back HTML to ship');
  assert.deepEqual(built.failed.map((gate) => gate.id), ['no-template-filler']);
  assert.equal(built.skills.unlazy.ok, false);
  assert.ok(built.skills.unlazy.passed < built.skills.unlazy.total);
  assert.match(built.failed[0].detail, /Your site/);
});

test('gateBuild repairs what can be repaired instead of refusing the build', () => {
  const page = pages.match('Build a website for a florist called Wild Stem.');
  const broken = page.html.replace(
    '</main>',
    '<p>{{headline}}</p><a href="#nowhere">More</a><input id="extra-field" type="text"></main>',
  );

  const built = gateBuild({ html: broken, brief: 'Build a website for a florist called Wild Stem.' });
  assert.equal(built.ok, true, 'the repairable faults should not stop the hand-off');
  assert.doesNotMatch(built.html, /\{\{headline\}\}/);
  assert.doesNotMatch(built.html, /href="#nowhere"/);
  assert.match(built.html, /id="extra-field" type="text" aria-label="extra field"/);
  assert.ok(
    built.skills['frontend-design'].repairs.some((repair) => /unfilled template copy/.test(repair)),
    'the repair should be reported, not hidden',
  );
});

test('a broken structure is refused rather than patched', () => {
  const page = pages.match('Build a website for a florist called Wild Stem.');
  const broken = page.html.replace('</section>', '');
  const built = gateBuild({ html: broken, brief: 'Build a website for a florist called Wild Stem.' });

  assert.equal(built.ok, false);
  assert.equal(built.html, null);
  assert.ok(built.failed.some((gate) => gate.id === 'balanced-structure'));
});

test('builtReply hands over a passing page with its ledger', () => {
  const brief = 'Build a website for a florist called Wild Stem.';
  const page = pages.match(brief);
  const reply = builtReply({
    text: 'Built it.',
    via: 'template',
    html: page.html,
    template: page.name,
    plan: page.plan,
    brief,
  });

  assert.equal(reply.mode, 'built');
  assert.ok(reply.page.length > 1000);
  assert.equal(reply.buildSkills.unlazy.ok, true);
  assert.equal(reply.buildFailure, undefined);
});

test('builtReply says what could not be built instead of handing over a failing page', () => {
  const brief = 'Build a website for a florist called Wild Stem.';
  const page = pages.match(brief);
  const reply = builtReply({
    text: 'Built it.',
    via: 'template',
    html: page.html.replace('<h1>Wild Stem</h1>', '<h1>Your site</h1>'),
    template: page.name,
    plan: page.plan,
    brief,
  });

  assert.equal(reply.mode, 'clarify', 'a failing build must not claim to be built');
  assert.equal(reply.page, undefined, 'a failing build must not ship a page');
  assert.deepEqual(reply.buildFailure, ['no-template-filler']);
  assert.equal(reply.buildSkills.unlazy.ok, false);

  const said = reply.chunks.join('');
  assert.match(said, /did not pass my checks/i);
  assert.match(said, /no taught-template filler/i, 'the reply should name the failed check');
  assert.match(said, /Nothing is in the preview/i, 'the reply must say the failing page is withheld');
  assert.doesNotMatch(said, /Built a/i);
});
