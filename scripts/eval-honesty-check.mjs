// Gate helper: evaluation files must be honest records.
// Each report is either a valid unmeasured record (not_run/blocked, no score)
// or a valid measured report that matches its frozen suite and carries evidence.
import fs from 'node:fs';
import path from 'node:path';
import {
  classifyReport,
  validateMeasuredReport,
  validateUnmeasuredReport,
} from './eval-measured-check.mjs';

const targets = [
  { name: 'baseline', report: 'eval/baseline-results/latest.json', suite: 'eval/baseline-suite.json', tasks: 24, model: 'kiln-v0.0.2-base' },
  { name: 'identity', report: 'eval/identity-results/latest.json', suite: 'eval/identity-suite.json', tasks: 12, model: 'kiln-v0.0.2-base' },
];

const problems = [];
const reports = {};
for (const target of targets) {
  let report;
  try {
    report = JSON.parse(fs.readFileSync(target.report, 'utf8'));
  } catch (error) {
    problems.push(`${target.name}: cannot read report (${error.message})`);
    continue;
  }
  reports[target.name] = report;
  if (report.status === 'measured') {
    problems.push(...validateMeasuredReport(report, { suitePath: target.suite, label: target.name }));
  } else {
    problems.push(...validateUnmeasuredReport(report, { suitePath: target.suite, label: target.name }));
    if (report.status === 'not_run') {
      if (report.tasks !== target.tasks) problems.push(`${target.name}: task count does not match the frozen suite`);
      if (report.model !== target.model) problems.push(`${target.name}: record must name the ${target.model} label`);
      if (report.reason !== 'runtime_unreachable') problems.push(`${target.name}: not_run reason must be runtime_unreachable`);
    }
  }
}

if (problems.length) {
  for (const problem of problems) console.error(problem);
  process.exit(1);
}
const classes = {
  baseline: classifyReport(reports.baseline),
  identity: classifyReport(reports.identity),
};
if (classes.baseline === 'not_run' && classes.identity === 'not_run') {
  const { baseline, identity } = reports;
  console.log(
    `EVAL NOT_RUN HONEST baseline=${baseline.tasks} identity=${identity.tasks} model=${baseline.model}`,
  );
} else {
  console.log(
    `EVAL RECORDS HONEST baseline=${classes.baseline} identity=${classes.identity} model=${reports.baseline.model}`,
  );
}
