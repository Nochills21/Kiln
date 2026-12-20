// Run axe-core (WCAG 2 A/AA) against the main Kiln pages in Chromium.
//
//   node scripts/a11y-audit.mjs [base]     (default http://127.0.0.1:8787)
//
// Fails (exit 1) on any serious or critical violation; prints moderate/minor
// counts for the report. This is the axe check referenced by TEST-PLAN.md.
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';

const BASE = process.argv[2] || process.env.KILN_BASE || 'http://127.0.0.1:8787';
const PAGES = ['/app', '/home', '/memories', '/settings', '/privacy', '/terms', '/report', '/'];
const VIEWPORTS = [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'desktop', width: 1440, height: 900 },
];

const browser = await chromium.launch();
let serious = 0;
for (const viewport of VIEWPORTS) {
  const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
  const page = await context.newPage();
  for (const route of PAGES) {
    await page.goto(`${BASE}${route}`, { waitUntil: 'load' });
    await page.waitForTimeout(400);
    const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    const byImpact = { critical: 0, serious: 0, moderate: 0, minor: 0 };
    for (const violation of results.violations) byImpact[violation.impact || 'minor'] += violation.nodes.length;
    serious += byImpact.critical + byImpact.serious;
    const state = byImpact.critical || byImpact.serious ? 'FAIL' : 'pass';
    console.log(`${viewport.name.padEnd(7)} ${route.padEnd(10)} ${state} critical=${byImpact.critical} serious=${byImpact.serious} moderate=${byImpact.moderate} minor=${byImpact.minor}`);
    for (const violation of results.violations) {
      if (violation.impact !== 'critical' && violation.impact !== 'serious') continue;
      const targets = violation.nodes.slice(0, 3).map((node) => node.target.join(' ')).join(', ');
      console.log(`  [${violation.impact}] ${violation.id}: ${targets}`);
    }
  }
  await context.close();
}
await browser.close();
console.log(`\n${serious} serious/critical node violation(s)`);
process.exit(serious > 0 ? 1 : 0);
