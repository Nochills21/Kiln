import fs from 'node:fs';
import path from 'node:path';
import {
  completeQueue,
  drainQueue,
  errorHash,
  failureSignature,
  KilnMemory,
  restoreQueue,
} from './memory.js';
import { createNemotronCompleter } from './llm.js';
import { fetchCleanDocs, researchContext, webSearch } from './internetResearch.js';
import { wrapUntrusted } from './sanitize.js';
import { NEMOTRON_DISTILLER_PROMPT } from './prompts.js';
import type {
  CleanDoc,
  DistillProposal,
  QueueRecord,
  SearchResult,
  ValidationResult,
  VerifiedFix,
} from './types.js';

/**
 * Asynchronous teacher-student loop. A failure is researched by Nemotron only
 * after the queue is drained in the background, and a fix is written to
 * kiln_memory only after an external sandbox validator applies it successfully.
 */

export interface DistillerDeps {
  search: (query: string, options?: { limit?: number }) => Promise<SearchResult[]>;
  fetchDocs: (url: string) => Promise<CleanDoc>;
  complete: (input: { system: string; user: string }) => Promise<DistillProposal>;
  validate: (input: {
    record: QueueRecord;
    proposal: DistillProposal;
    docs: CleanDoc[];
  }) => Promise<ValidationResult>;
  memory: KilnMemory;
}

export interface DistillOutcome {
  recordId: string;
  verified: boolean;
  reason?: string;
  fix?: VerifiedFix;
}

export function buildResearchQuery(record: QueueRecord): string {
  const diagnostic = record.diagnostics[0];
  const versions = Object.entries(record.libraryVersions)
    .slice(0, 6)
    .map(([key, value]) => `${key}@${value}`)
    .join(' ');
  return [
    diagnostic?.message || record.error.message,
    diagnostic?.code,
    versions,
    record.brief,
  ]
    .filter(Boolean)
    .join(' ')
    .slice(0, 500);
}

export function parseProposal(value: unknown): DistillProposal {
  if (!value || typeof value !== 'object') throw new Error('teacher returned no proposal');
  const raw = value as Record<string, unknown>;
  const rootCause = String(raw.rootCause || '').trim();
  const fixPattern = String(raw.fixPattern || '').trim();
  const patch = String(raw.patch || '').trim();
  if (!rootCause || !fixPattern) throw new Error('teacher proposal is missing rootCause or fixPattern');
  const libraries: Record<string, string> = {};
  if (raw.libraries && typeof raw.libraries === 'object') {
    for (const [name, version] of Object.entries(raw.libraries as Record<string, unknown>).slice(0, 20)) {
      if (typeof version === 'string') libraries[name] = version;
    }
  }
  return {
    rootCause,
    fixPattern,
    patch,
    confidence: Math.max(0, Math.min(1, Number(raw.confidence) || 0)),
    libraries,
  };
}

export async function distillRecord(record: QueueRecord, deps: DistillerDeps): Promise<DistillOutcome> {
  const query = buildResearchQuery(record);
  let results: SearchResult[] = [];
  try {
    results = await deps.search(query, { limit: 5 });
  } catch (error) {
    return { recordId: record.id, verified: false, reason: `search failed: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!results.length) return { recordId: record.id, verified: false, reason: 'no search results' };

  const docs: CleanDoc[] = [];
  for (const result of results.slice(0, 3)) {
    try {
      docs.push(await deps.fetchDocs(result.url));
    } catch {
      // A page that cannot be read is not evidence; keep going.
    }
  }
  if (!docs.length) return { recordId: record.id, verified: false, reason: 'no readable documentation' };

  let proposal: DistillProposal;
  try {
    proposal = parseProposal(
      await deps.complete({
        system: NEMOTRON_DISTILLER_PROMPT,
        user: JSON.stringify({
          failure: record,
          evidence: wrapUntrusted(
            researchContext(results, docs).slice(0, 24_000),
            'teacher research',
          ),
        }),
      }),
    );
  } catch (error) {
    return { recordId: record.id, verified: false, reason: `teacher failed: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (proposal.confidence < 0.5) {
    return { recordId: record.id, verified: false, reason: `confidence too low (${proposal.confidence})` };
  }

  let validation: ValidationResult;
  try {
    validation = await deps.validate({ record, proposal, docs });
  } catch (error) {
    return { recordId: record.id, verified: false, reason: `validator failed: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!validation.ok) {
    return { recordId: record.id, verified: false, reason: validation.reason || 'sandbox validation failed' };
  }

  const signature = record.signature || failureSignature(record.diagnostics);
  const hash = record.errorHash || errorHash(signature, record.libraryVersions);
  const fix = deps.memory.remember({
    errorHash: hash,
    signature,
    libraryVersions: { ...record.libraryVersions, ...proposal.libraries },
    rootCause: proposal.rootCause,
    fixPattern: proposal.fixPattern,
    evidence: [
      validation.evidence || '',
      ...docs.map((doc) => `${doc.title} ${doc.url}`),
    ]
      .filter(Boolean)
      .join('\n')
      .slice(0, 8_000),
    libraries: proposal.libraries,
  });
  return { recordId: record.id, verified: true, fix };
}

export interface QueueSummary {
  processed: number;
  verified: number;
  rejected: number;
  outcomes: DistillOutcome[];
}

/** Drain the queue once. Successful records are archived; failed research is kept for retry. */
export async function processTeacherQueue({
  deps,
  limit = 5,
  dir = process.env.KILN_QUEUE_DIR || path.join('.kiln'),
}: {
  deps: DistillerDeps;
  limit?: number;
  dir?: string;
}): Promise<QueueSummary> {
  const { records, processingFile } = drainQueue(dir);
  const selected = records.slice(0, Math.max(1, limit));
  const rest = records.slice(selected.length);
  const outcomes: DistillOutcome[] = [];
  const retry: QueueRecord[] = [...rest];

  for (const record of selected) {
    try {
      const outcome = await distillRecord(record, deps);
      outcomes.push(outcome);
      if (!outcome.verified) retry.push(record);
    } catch (error) {
      outcomes.push({
        recordId: record.id,
        verified: false,
        reason: error instanceof Error ? error.message : String(error),
      });
      retry.push(record);
    }
  }

  if (processingFile) {
    const rejected = outcomes.filter((outcome) => !outcome.verified);
    if (rejected.length) {
      const rejectFile = path.join(dir, 'teacher-rejected.jsonl');
      fs.mkdirSync(dir, { recursive: true });
      for (const outcome of rejected) {
        fs.appendFileSync(rejectFile, `${JSON.stringify(outcome)}\n`);
      }
    }
    if (retry.length) restoreQueue(processingFile, retry, dir);
    else completeQueue(processingFile);
  }

  return {
    processed: selected.length,
    verified: outcomes.filter((outcome) => outcome.verified).length,
    rejected: outcomes.filter((outcome) => !outcome.verified).length,
    outcomes,
  };
}

/** The sandbox validator is an HTTP boundary owned by the agent host, not a fake success. */
export function createHttpValidator(
  url = process.env.KILN_VALIDATOR_URL,
  token = process.env.KILN_VALIDATOR_TOKEN,
): DistillerDeps['validate'] {
  if (!url) {
    return async () => ({
      ok: false,
      reason: 'KILN_VALIDATOR_URL is not configured; refusing to store an unverified fix',
    });
  }
  return async ({ record, proposal, docs }) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120_000);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          record,
          proposal,
          evidence: docs.map((doc) => ({ url: doc.url, title: doc.title })),
        }),
        signal: controller.signal,
      });
      if (!response.ok) return { ok: false, reason: `validator returned ${response.status}` };
      const data = (await response.json()) as ValidationResult;
      return {
        ok: Boolean(data.ok),
        reason: data.reason,
        evidence: data.evidence,
      };
    } catch (error) {
      return { ok: false, reason: `validator unreachable: ${error instanceof Error ? error.message : String(error)}` };
    } finally {
      clearTimeout(timer);
    }
  };
}

export function createDefaultDeps(memory = new KilnMemory()): DistillerDeps {
  return {
    search: (query, options) => webSearch(query, options),
    fetchDocs: (url) => fetchCleanDocs(url),
    complete: createNemotronCompleter(),
    validate: createHttpValidator(),
    memory,
  };
}
