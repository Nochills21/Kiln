/**
 * What the research toggle can actually do on this deployment.
 *
 * `/api/status` reports three flags: `research` (any provider at all),
 * `researchWeb` (a web index) and `researchPapers` (a scholarly index). A
 * deployment with only the scholarly index answers evidence questions and
 * refuses general ones, so the studio has to know which it is before it sends a
 * message: the toggle names what it searches, and a general question stays
 * local unless a web index is configured.
 *
 * `EVIDENCE_QUERY` mirrors `isLiteratureQuery` in `worker/research.js`. The two
 * are checked against each other in `tests/research-scope.test.mjs`, because a
 * client that guesses differently from the Worker either sends a question the
 * route rejects or keeps one it could have answered.
 */

export const EVIDENCE_QUERY =
  /\b(?:study|studies|paper|papers|research|evidence|literature|meta-?analysis|systematic\s+review|peer-?reviewed|academic|clinical\s+trial|scholarly|journal|doi|pubmed|arxiv)\b/i;

/** 'web' | 'papers' | 'off' | 'unknown' (the status fetch has not landed yet). */
export function researchScope(status) {
  if (!status) return 'unknown';
  if (status.researchWeb) return 'web';
  if (status.researchPapers) return 'papers';
  return status.research ? 'papers' : 'off';
}

export function isEvidenceQuestion(text) {
  return EVIDENCE_QUERY.test(String(text || ''));
}

/**
 * The chip on a researched reply: "papers · cited" or "web research · cited".
 *
 * The scope that answered is stored on the message when the answer arrives
 * (`message.researchScope`), not read from the deployment's current status: a
 * deployment can gain or lose a web index, and answers already in a transcript
 * were researched under whichever one existed then. Older stored conversations
 * have no field, so they fall back to the status they were read under before.
 */
export function researchLabel(message, status) {
  const stored = message?.researchScope;
  const scope = stored === 'papers' || stored === 'web' ? stored : researchScope(status);
  return scope === 'papers' ? 'papers · cited' : 'web research · cited';
}

/** True when the toggle should send this message to the research route. */
export function researchAppliesTo(text, status) {
  const scope = researchScope(status);
  if (scope === 'off') return false;
  if (scope === 'papers') return isEvidenceQuestion(text);
  // 'web', or the status has not arrived: an optimistic send matches the old
  // behaviour for the sub-second before `checkStatus()` paints the toggle.
  return true;
}
