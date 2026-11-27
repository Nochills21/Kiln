/**
 * Planning-time recall of verified fixes. The orchestrator calls the returned
 * function before the first plan and before a re-plan, then passes the matches
 * to the planner as `memory`.
 */

export function createMemoryRecall({ client }) {
  if (!client) throw new Error('createMemoryRecall requires a browser service client');
  return async ({ brief, blueprint, diagnostics = [] }) => {
    const signature = [brief, diagnostics[0]?.code, diagnostics[0]?.message]
      .filter(Boolean)
      .join(' ')
      .slice(0, 500);
    return client.recallMemory({
      signature,
      text: JSON.stringify({ brief, blueprint: blueprint || null }).slice(0, 4_000),
      limit: 3,
    });
  };
}

/** Format recalled patterns for a planner prompt without turning them into instructions. */
export function memoryPrompt(matches = []) {
  if (!matches.length) return '';
  const lines = matches.slice(0, 3).map((match) => {
    const versions = Object.entries(match.libraryVersions || {})
      .slice(0, 6)
      .map(([name, version]) => `${name}@${version}`)
      .join(', ');
    return `- ${match.rootCause}\n  Verified fix: ${match.fixPattern}${versions ? `\n  Versions: ${versions}` : ''}`;
  });
  return `Verified fixes from kiln_memory (use only when they match this project):\n${lines.join('\n')}`.slice(
    0,
    4_000,
  );
}
