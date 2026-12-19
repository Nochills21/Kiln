/**
 * Evidence-based evaluation of completed agent runs.
 *
 * This module summarizes recorded verifier outcomes. It never treats model
 * prose, confidence, or a synthesis headline as proof of success.
 */
function finiteCount(value) {
  return Number.isInteger(value) && value >= 0 ? value : 0;
}

export function summarizeRunOutcomes(traces = []) {
  if (!Array.isArray(traces)) throw new TypeError('traces must be an array');
  const runs = [];
  for (const input of traces.slice(0, 10_000)) {
    const events = Array.isArray(input?.events) ? input.events : input;
    if (!Array.isArray(events)) continue;
    const outcomeEvent = [...events].reverse().find((event) => event?.type === 'run-outcome');
    if (!outcomeEvent || !outcomeEvent.data || typeof outcomeEvent.data.ok !== 'boolean') continue;
    const checks = events.filter((event) => event?.type === 'verify' && typeof event.data?.passed === 'boolean')
      .map((event) => ({ passed: event.data.passed, attempt: finiteCount(event.data.attempt) }));
    const finalCheck = checks.at(-1) || null;
    const hadFailure = checks.some((check) => !check.passed);
    const repaired = Boolean(finalCheck?.passed && hadFailure);
    const regressed = Boolean(finalCheck && !finalCheck.passed && checks.some((check) => check.passed));
    runs.push({
      runId: String(outcomeEvent.data.runId || outcomeEvent.data.id || ''),
      ok: outcomeEvent.data.ok === true,
      reason: String(outcomeEvent.data.reason || ''),
      attempts: finiteCount(outcomeEvent.data.attempts),
      replans: finiteCount(outcomeEvent.data.replans),
      verificationCount: checks.length,
      finalVerificationPassed: finalCheck?.passed ?? null,
      repairedAfterFailure: repaired,
      regressedAfterPass: regressed,
      acceptancePassed: outcomeEvent.data.acceptancePassed === true,
      uiPassed: outcomeEvent.data.uiPassed === true,
    });
  }
  const total = runs.length;
  const successful = runs.reduce((count, run) => count + (run.ok === true ? 1 : 0), 0);
  const verified = runs.filter((run) => run.finalVerificationPassed === true).length;
  const repaired = runs.filter((run) => run.repairedAfterFailure).length;
  const regressed = runs.filter((run) => run.regressedAfterPass).length;
  const rate = (count, denominator) => denominator ? Number((count / denominator).toFixed(3)) : null;
  return {
    schemaVersion: 1,
    kind: 'kiln-run-outcome-evaluation',
    runs: total,
    successfulRuns: successful,
    successRate: rate(successful, total),
    finalVerificationPasses: verified,
    finalVerificationRate: rate(verified, total),
    repairedRuns: repaired,
    regressionRuns: regressed,
    meanAttempts: total ? Number((runs.reduce((sum, run) => sum + run.attempts, 0) / total).toFixed(2)) : null,
    meanReplans: total ? Number((runs.reduce((sum, run) => sum + run.replans, 0) / total).toFixed(2)) : null,
    note: 'Descriptive telemetry only. This report does not prove causation, change routing, modify lessons, or train model weights.',
    results: runs,
  };
}
