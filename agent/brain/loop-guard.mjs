import crypto from 'node:crypto';
import { signatureOf } from '../verify.mjs';

/**
 * Stuck detection, in code.
 *
 * A repair loop can fail in four distinct ways, and the old runtime saw only
 * one of them (two identical diagnostic signatures). This guard also sees the
 * same action stream returned twice, two workspace states oscillating, and an
 * applied change that did not move the failure. When it fires, it returns a
 * directive the next prompt must carry: what was already tried and what to do
 * differently. It never silently retries.
 */

function hash(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 16);
}

function normalizeActions(text) {
  return String(text || '')
    .replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function surfaceHash(surface) {
  if (!surface || typeof surface !== 'object') return '';
  const keys = Object.keys(surface).sort();
  if (!keys.length) return '';
  return hash(keys.map((key) => `${key}:${(surface[key] || []).join(',')}`).join('|'));
}

export function createLoopGuard({ maxIdentical = 2, maxSignatureRepeats = 2, maxVisualRepeats = 2 } = {}) {
  const actionHashes = [];
  const signatures = [];
  const surfaces = [];
  const visualKeys = [];
  let replans = 0;

  const guard = {
    /** Record one execute+verify cycle and decide whether the run is stuck. */
    observe({ actions = '', diagnostics = [], applied = 0, surface = null, visualDefects = [] } = {}) {
      const normalized = normalizeActions(actions);
      const actionHash = normalized ? hash(normalized) : '';
      if (actionHash) actionHashes.push(actionHash);

      const signature = signatureOf(diagnostics);
      if (signature) signatures.push(signature);

      const files = surfaceHash(surface);
      if (files) surfaces.push(files);

      const visual = (Array.isArray(visualDefects) ? visualDefects : [])
        .map((defect) => `${defect.category || ''}|${defect.selector || ''}|${defect.viewport || ''}`)
        .filter((entry) => entry !== '||')
        .sort();
      visualKeys.push(visual.join(','));

      let identical = 0;
      for (let index = actionHashes.length - 1; index >= 0; index -= 1) {
        if (actionHashes[index] !== actionHash || !actionHash) break;
        identical += 1;
      }

      let signatureRepeats = 0;
      for (let index = signatures.length - 1; index >= 0; index -= 1) {
        if (signatures[index] !== signature || !signature) break;
        signatureRepeats += 1;
      }

      const oscillation =
        files.length >= 3 && surfaces[surfaces.length - 1] === surfaces[surfaces.length - 3];

      const previous = signatures[signatures.length - 2];
      const noProgress = Boolean(signature) && applied > 0 && previous === signature;

      const repeatedVisual = visual.filter(Boolean);
      let visualRepeats = 0;
      if (repeatedVisual.length) {
        for (let index = visualKeys.length - 1; index >= 0; index -= 1) {
          if (visualKeys[index] !== visualKeys[visualKeys.length - 1]) break;
          visualRepeats += 1;
        }
      }

      const reasons = [];
      if (identical >= maxIdentical) reasons.push('identical-actions');
      if (signatureRepeats >= maxSignatureRepeats) reasons.push('same-diagnostics');
      if (oscillation) reasons.push('oscillation');
      if (visualRepeats >= maxVisualRepeats) reasons.push('same-visual-defect');
      if (noProgress && !reasons.length) reasons.push('no-progress');

      const stuck = reasons.length > 0;
      return {
        stuck,
        reasons,
        identical,
        signatureRepeats,
        visualRepeats,
        signature,
        directive: stuck ? directiveFor(reasons, { signature, identical, signatureRepeats, repeatedVisual }) : '',
      };
    },

    /** Called after a re-plan so consecutive counters restart, history stays. */
    resetStrategy() {
      replans += 1;
      signatures.length = 0;
      actionHashes.length = 0;
      visualKeys.length = 0;
    },

    get replans() {
      return replans;
    },
  };

  return guard;
}

function directiveFor(reasons, { signature, identical, signatureRepeats, repeatedVisual = [] }) {
  const lines = [];
  if (reasons.includes('same-visual-defect')) {
    lines.push(
      `VISUAL_STRATEGY_SHIFT: the same UI defect survived repair (${repeatedVisual.slice(0, 4).join('; ')}). Stop tweaking the same class. Inspect the parent flex/grid container, the computed styles and the CSS cascade, then change the layout mechanism.`,
    );
  }
  lines.push('Do not repeat a failing approach.');
  if (reasons.includes('identical-actions')) {
    lines.push(
      `Your last ${identical} turns returned the same action stream. Returning it again is forbidden; diagnose first, then make a different, smaller edit.`,
    );
  }
  if (reasons.includes('same-diagnostics')) {
    lines.push(
      `The last ${signatureRepeats} attempts produced the same failure signature (${signature}). A local edit to the same lines has not worked: change strategy or fix the cause the signature names.`,
    );
  }
  if (reasons.includes('oscillation')) {
    lines.push(
      'The workspace has returned to an earlier state while the failure is unchanged. Stop reverting between two versions and choose one correct shape.',
    );
  }
  if (reasons.includes('no-progress')) {
    lines.push(
      'Files changed but the failure did not move. The edit is not addressing the reported cause.',
    );
  }
  lines.push('State in one sentence what you believe the cause is, then edit only what that cause requires.');
  return lines.join('\n');
}

export { signatureOf };
