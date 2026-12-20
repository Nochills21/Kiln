// Gate helper: evaluation files must stay not_run while no runtime can produce scores.
import { readFileSync } from 'node:fs';

const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const baseline = read('eval/baseline-results/latest.json');
const identity = read('eval/identity-results/latest.json');

const problems = [];
if (baseline.status !== 'not_run' || baseline.reason !== 'runtime_unreachable') {
  problems.push('baseline result is not an honest not_run/runtime_unreachable record');
}
if (identity.status !== 'not_run' || identity.reason !== 'runtime_unreachable') {
  problems.push('identity result is not an honest not_run/runtime_unreachable record');
}
if (baseline.model !== 'kiln-v0.0.2-base' || identity.model !== 'kiln-v0.0.2-base') {
  problems.push('evaluation records must name the kiln-v0.0.2-base label');
}
if (baseline.tasks !== 24 || identity.tasks !== 12) {
  problems.push('evaluation task counts do not match the frozen suites');
}
if (baseline.overall !== null || identity.overall !== null) {
  problems.push('a not_run report must not carry a score');
}
if (problems.length) {
  for (const problem of problems) console.error(problem);
  process.exit(1);
}
console.log(
  `EVAL NOT_RUN HONEST baseline=${baseline.tasks} identity=${identity.tasks} model=${baseline.model}`,
);
