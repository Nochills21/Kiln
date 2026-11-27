/**
 * Context packing.
 *
 * The old prompt path concatenated sections and hard-sliced the result, which
 * could decapitate the blueprint while keeping a redundant repo listing. Here
 * every section declares a priority and its own budget. Rendering keeps the
 * highest-priority sections intact, truncates the section that crosses the
 * limit, and drops the rest — recorded, never silent.
 *
 * Deterministic and side-effect free: the same sections always produce the
 * same prompt.
 */

export function createPacker({ maxChars = 60_000, minSection = 120 } = {}) {
  if (!Number.isInteger(maxChars) || maxChars < 1) throw new Error('maxChars must be a positive integer');
  const sections = [];
  const seen = new Set();

  return {
    /**
     * Add a section. `priority` is 0..100; equal priorities keep insertion
     * order. A repeated id replaces nothing and is ignored, so callers can be
     * careless without duplicating context.
     */
    add({ id, text, priority = 50 }) {
      const body = String(text ?? '').trim();
      if (!body || !id) return;
      if (seen.has(id)) return;
      seen.add(id);
      sections.push({ id, text: body, priority: Math.max(0, Math.min(100, Number(priority) || 0)), order: sections.length });
    },
    get size() {
      return sections.length;
    },
    render() {
      const ordered = [...sections].sort((a, b) => b.priority - a.priority || a.order - b.order);
      const kept = [];
      const dropped = [];
      const truncated = [];
      let used = 0;

      for (const section of ordered) {
        const separator = kept.length ? 2 : 0; // "\n\n"
        const room = maxChars - used - separator;
        if (room < Math.min(minSection, section.text.length)) {
          dropped.push(section.id);
          continue;
        }
        if (section.text.length <= room) {
          kept.push(section.text);
          used += section.text.length + separator;
          continue;
        }
        const cut = section.text.slice(0, Math.max(0, room - 40)).replace(/\s+\S*$/, '');
        const note = `\n… [${section.id} truncated ${section.text.length - cut.length} chars]`;
        kept.push(`${cut}${note}`);
        truncated.push(section.id);
        used += cut.length + note.length + separator;
      }

      return {
        text: kept.join('\n\n'),
        used,
        budget: maxChars,
        kept: ordered.filter((section) => !dropped.includes(section.id)).map((section) => section.id),
        dropped,
        truncated,
      };
    },
  };
}

const DIAGNOSTIC_LIMIT = 12;
const MESSAGE_LIMIT = 400;

/**
 * Structured diagnostics only: dedupe by signature, cap the message, never
 * dump a raw build log into a prompt.
 */
export function compactDiagnostics(diagnostics = [], { limit = DIAGNOSTIC_LIMIT } = {}) {
  const seen = new Set();
  const out = [];
  for (const entry of Array.isArray(diagnostics) ? diagnostics : []) {
    if (!entry || typeof entry !== 'object') continue;
    const line = Number.isFinite(entry.line) ? entry.line : 1;
    const column = Number.isFinite(entry.column) ? entry.column : 1;
    const code = String(entry.code || 'ERROR').slice(0, 60);
    const message = String(entry.message || '').replace(/\s+/g, ' ').trim().slice(0, MESSAGE_LIMIT);
    const key = `${entry.file || ''}:${line}:${code}:${message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      stage: entry.stage || 'verify',
      file: entry.file || '',
      line,
      column,
      code,
      message: message || code,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** Render compact diagnostics as prompt lines. */
export function diagnosticsText(diagnostics = [], options = {}) {
  return compactDiagnostics(diagnostics, options)
    .map(
      (entry) =>
        `- ${entry.file || '(project)'}:${entry.line}:${entry.column} ${entry.code} ${entry.message}`.trim(),
    )
    .join('\n');
}

/**
 * Character-budget a repo map string before it reaches a section, so the packer
 * keeps a whole map rather than truncating through the middle of a path.
 */
export function clipMap(text, maxChars) {
  const body = String(text || '');
  if (body.length <= maxChars) return body;
  const cut = body.slice(0, maxChars);
  const lastLine = cut.lastIndexOf('\n');
  return `${cut.slice(0, lastLine > 0 ? lastLine : maxChars)}\n(remaining map omitted for budget)`;
}
