const METHOD_LABELS = {
  alias: 'Exact alias match',
  phrasing: 'Matched phrasing',
  meaning: 'Semantic match',
  'rare-slot': 'Specific subject match',
  rerank: 'Local reranking',
  lexical: 'Keyword match',
};

const TOOL_LABELS = {
  'quantity-chain': 'multi-step calculation',
  quantity: 'quantity calculation',
  rate: 'rate calculation',
  'unit-price': 'unit-price calculation',
  speed: 'speed calculation',
  'mixed-units': 'unit conversion',
  'percentage-amount': 'percentage calculation',
  'percentage': 'percentage calculation',
  'logical-proof': 'premise-based logic check',
};

/**
 * Build a user-safe explanation from the public reply metadata.
 *
 * This deliberately does not expose ranking scores, hidden candidates,
 * parser state, or chain-of-thought. Retrieval scores are not probabilities.
 */
export function describeAnswer(message) {
  if (!message || typeof message !== 'object' || !message.why || typeof message.why !== 'object') {
    return null;
  }

  const why = message.why;
  const reasoning = why.reasoning && typeof why.reasoning === 'object' ? why.reasoning : {};
  const via = String(message.via || why.winner?.via || '');
  const unknown = message.mode === 'unknown';

  let method = 'Local knowledge retrieval';
  let explanation = 'Kiln selected a locally stored knowledge record for this reply.';

  if (via === 'research' || message.mode === 'researched') {
    method = 'Web research';
    explanation = 'Kiln used retrieved web sources. Review the citations attached to the answer.';
  } else if (via === 'device-memory' || message.mode === 'memory') {
    method = 'Your device memory';
    explanation = 'This reply used information saved in the device memory for this account.';
  } else if (via === 'fallback' || message.mode === 'fallback') {
    method = 'Local fallback';
    explanation = 'A local CPU model composed this reply from retrieved evidence.';
  } else if (via === 'tool' || reasoning.kind === 'deterministic') {
    const tool = TOOL_LABELS[reasoning.tool] || String(reasoning.tool || 'local calculation').replace(/[-_]/g, ' ');
    method = 'Deterministic local tool';
    explanation = `Kiln used its built-in ${tool}. It did not retrieve a conversational answer from the training corpus.`;
  } else if (reasoning.kind === 'insufficient-evidence') {
    method = 'Insufficient information';
    explanation = 'The available information was not enough to calculate or establish a reliable result, so Kiln did not fill in the gaps.';
  } else if (unknown) {
    method = 'No accepted knowledge match';
    explanation = 'No stored memory passed the answer checks. Kiln abstained instead of presenting a weak match as an answer.';
  } else if (METHOD_LABELS[via]) {
    method = METHOD_LABELS[via];
    explanation = `Kiln selected a local knowledge record using a ${method.toLowerCase()}.`;
  }

  const sources = [];
  const addSource = (value) => {
    if (typeof value !== 'string' || !value.trim()) return;
    const clean = value.trim();
    if (!sources.includes(clean)) sources.push(clean);
  };

  if (why.winner?.prompt === '[shared example]') addSource('Shared training example');
  else addSource(why.winner?.prompt);

  for (const source of Array.isArray(why.synthesis?.sources) ? why.synthesis.sources : []) {
    addSource(source);
    if (sources.length >= 3) break;
  }

  const direct = Math.max(0, Number(reasoning.direct) || 0);
  const unsupported = Math.max(0, Number(reasoning.unsupported) || 0);
  const conflicts = Math.max(
    0,
    Number(reasoning.contradicted) || 0,
    Number(why.evidence?.conflicts) || 0,
  );

  let evidence = 'No separate source-text check was recorded for this reply.';
  if (reasoning.kind === 'insufficient-evidence') {
    evidence = 'The request did not contain enough explicit information; no result was assumed.';
  } else if (reasoning.kind === 'deterministic') {
    evidence = 'The result was produced by a deterministic local tool, not recalled from a stored knowledge record.';
  } else if (conflicts > 0 || reasoning.uncertainty === 'sources disagree') {
    evidence = 'Kiln found conflicting local records and kept the disagreement visible rather than presenting the result as settled.';
  } else if (unsupported > 0) {
    evidence = 'A composed claim did not match its named source text, so Kiln fell back to the accepted primary record.';
  } else if (direct > 0) {
    evidence = `${direct} answer claim${direct === 1 ? '' : 's'} matched the text of its named local source. This checks traceability, not whether the source is independently true.`;
  } else if (why.synthesis?.sourceCount > 1) {
    evidence = `The reply was composed from ${why.synthesis.sourceCount} local records, with copied claims checked against their source text.`;
  } else if (why.winner) {
    evidence = 'One accepted local knowledge record supplied the answer.';
  } else if (unknown) {
    evidence = 'No record met the acceptance checks.';
  }

  return {
    method,
    explanation,
    evidence,
    sources: unknown ? [] : sources.slice(0, 3),
  };
}
