/**
 * Health semantics for the private browser service.
 *
 * Research answers do not require a teacher: when a search provider is
 * configured, `answerResearch` can always fall back to an extractive,
 * citation-bearing answer. A teacher only upgrades synthesis. Keep this
 * calculation separate from server startup so it is testable without opening
 * the SQLite store or binding a port.
 */

type Env = Record<string, string | undefined>;

export interface HealthPayload {
  ok: true;
  service: 'kiln-browser';
  memory: number;
  search: boolean;
  papers: boolean;
  researchAnswer: boolean;
  teacher: boolean;
  fallback: boolean;
  validator: boolean;
  previewOrigins: string[];
}

export function searchProviderConfigured(env: Env = process.env): boolean {
  return Boolean(
    env.TAVILY_API_KEY ||
      env.BRAVE_SEARCH_API_KEY ||
      env.KILN_SEARXNG_URL ||
      env.KILN_DDG_SEARCH ||
      env.KILN_RESEARCH_MCP_URL,
  );
}

export function teacherConfigured(env: Env = process.env): boolean {
  return Boolean(env.NEMOTRON_API_KEY || env.NVIDIA_API_KEY);
}

export function healthPayload({
  memory,
  previewOrigins,
  env = process.env,
}: {
  memory: number;
  previewOrigins: string[];
  env?: Env;
}): HealthPayload {
  const search = searchProviderConfigured(env);
  return {
    ok: true,
    service: 'kiln-browser',
    memory,
    search,
    papers: Boolean(env.KILN_RESEARCH_MCP_URL),
    // Search is the capability gate; a teacher is optional synthesis.
    researchAnswer: search,
    teacher: teacherConfigured(env),
    // The sidecar has a loopback default, but advertise it only when the
    // operator has explicitly configured this service for fallback.
    fallback: Boolean(env.KILN_FALLBACK_URL || env.KILN_FALLBACK_MODEL),
    validator: Boolean(env.KILN_VALIDATOR_URL),
    previewOrigins,
  };
}
