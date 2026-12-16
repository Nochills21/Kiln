/**
 * Evidence-based local model selection.
 *
 * Uses completed Kiln agent benchmark reports only. It never infers quality
 * from model names, parameter counts or provider branding, and it never
 * changes the active model configuration.
 */

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function wilsonLowerBound(successes, trials, z = 1.96) {
  if (!Number.isInteger(successes) || !Number.isInteger(trials) || trials <= 0
    || successes < 0 || successes > trials) return 0;
  const p = successes / trials;
  const z2 = z * z;
  const denominator = 1 + z2 / trials;
  const center = p + z2 / (2 * trials);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * trials)) / trials);
  return Math.max(0, (center - margin) / denominator);
}

export function validateBenchmarkReport(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)
    || report.schemaVersion !== 1 || report.benchmark !== 'kiln-local-agent'
    || !Array.isArray(report.summary) || !Array.isArray(report.results)) {
    throw new TypeError('expected a schemaVersion 1 Kiln local-agent benchmark report');
  }
  if (report.summary.length > 12 || report.results.length > 600) {
    throw new RangeError('benchmark report exceeds model or result limits');
  }
  const seen = new Set();
  for (const row of report.summary) {
    if (!row || typeof row.model !== 'string' || !row.model.trim()
      || row.model.length > 160 || seen.has(row.model)
      || !Number.isInteger(row.tasks) || row.tasks < 0
      || !Number.isInteger(row.successes) || row.successes < 0 || row.successes > row.tasks
      || !finite(row.successRate) || row.successRate < 0 || row.successRate > 1
      || (row.p90DurationMs !== null && !finite(row.p90DurationMs))) {
      throw new TypeError('benchmark summary contains invalid or duplicate model metrics');
    }
    seen.add(row.model);
  }
  return report;
}

/**
 * Rank candidates by conservative success-rate confidence, then p90 latency.
 * A model needs repeated evidence before it can be recommended.
 */
export function selectModelsFromBenchmark(report, {
  minTasks = 3,
  minSuccessRate = 0.5,
  maxP90Ms = Infinity,
  resourcePlan = null,
} = {}) {
  validateBenchmarkReport(report);
  if (!Number.isInteger(minTasks) || minTasks < 1 || minTasks > 100
    || !finite(minSuccessRate) || minSuccessRate < 0 || minSuccessRate > 1
    || !(maxP90Ms === Infinity || (finite(maxP90Ms) && maxP90Ms > 0))) {
    throw new RangeError('invalid model selection thresholds');
  }
  const resourceById = new Map(
    (Array.isArray(resourcePlan?.modelCandidates) ? resourcePlan.modelCandidates : [])
      .filter((item) => item && typeof item.id === 'string')
      .map((item) => [item.id, item]),
  );
  const assessed = report.summary.map((row) => {
    const resource = resourceById.get(row.model) || null;
    const sampleAdequate = row.tasks >= minTasks;
    const latencyAcceptable = row.p90DurationMs === null || row.p90DurationMs <= maxP90Ms;
    const memoryAcceptable = resource?.fitsHostRamEstimate !== false;
    const eligible = sampleAdequate && row.successRate >= minSuccessRate
      && latencyAcceptable && memoryAcceptable;
    return {
      model: row.model,
      tasks: row.tasks,
      successes: row.successes,
      successRate: row.successRate,
      confidenceLowerBound: Number(wilsonLowerBound(row.successes, row.tasks).toFixed(4)),
      medianDurationMs: row.medianDurationMs ?? null,
      p90DurationMs: row.p90DurationMs ?? null,
      averageModelCalls: row.averageModelCalls ?? null,
      eligible,
      exclusions: [
        ...(!sampleAdequate ? ['insufficient benchmark samples'] : []),
        ...(row.successRate < minSuccessRate ? ['success rate below threshold'] : []),
        ...(!latencyAcceptable ? ['p90 latency exceeds threshold'] : []),
        ...(!memoryAcceptable ? ['model exceeds supplied host-memory estimate'] : []),
      ],
      resourceEstimate: resource ? {
        estimatedTotalGb: resource.estimatedTotalGb,
        fitsHostRamEstimate: resource.fitsHostRamEstimate,
      } : null,
    };
  }).sort((a, b) => Number(b.eligible) - Number(a.eligible)
    || b.confidenceLowerBound - a.confidenceLowerBound
    || (a.p90DurationMs ?? Number.MAX_SAFE_INTEGER) - (b.p90DurationMs ?? Number.MAX_SAFE_INTEGER)
    || a.model.localeCompare(b.model));
  const winner = assessed.find((item) => item.eligible) || null;
  return {
    schemaVersion: 1,
    sourceCreatedAt: report.createdAt || null,
    generatedAt: new Date().toISOString(),
    policy: {
      minTasks,
      minSuccessRate,
      maxP90Ms: Number.isFinite(maxP90Ms) ? maxP90Ms : null,
      ranking: 'Wilson 95% lower confidence bound, then p90 latency, then stable model id',
    },
    recommendedModel: winner?.model || null,
    recommendationNote: winner
      ? 'Best eligible candidate in this benchmark report. Validate on a separate held-out suite before changing defaults.'
      : 'No model has enough measured evidence and meets all configured thresholds. Run more benchmark repetitions or adjust constraints deliberately.',
    candidates: assessed,
    limitations: [
      'A benchmark recommendation is only as representative as its task suite.',
      'Repeated runs on one machine do not establish general performance across hardware.',
      'Confidence bounds are descriptive and do not correct for benchmark-suite bias.',
      'Resource estimates are approximate and do not guarantee the model server can load a model.',
      'This report does not automatically change model routing or download/load a model.',
    ],
  };
}

/** Choose a measured alternative after a failed attempt; never self-escalates. */
export function selectMeasuredFallback(report, currentModel, options = {}) {
  const selection = selectModelsFromBenchmark(report, options);
  return selection.candidates.find((item) => item.eligible && item.model !== currentModel)?.model || null;
}
