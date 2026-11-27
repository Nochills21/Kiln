/**
 * Full-fidelity Kiln trajectory capture (opt-in).
 *
 * Kiln's default run trace deliberately redacts prompts, completions and
 * patches. Training needs those bytes, so this hook wraps the two injection
 * points the agent already exposes:
 *
 *   const logger = createTraceLogger({ file: '.kiln/training/traces.jsonl' });
 *   const adapters = createModelAdapters({ root, fetchImpl: logger.fetch });
 *   await createOrchestrator({
 *     ...,
 *     planner: adapters.planner,
 *     builder: adapters.builder,
 *     debugger: adapters.debugger,
 *     onEvent: logger.onEvent,
 *   }).run(brief);
 *
 * It records the exact OpenAI-compatible `[system, user]` request and the
 * assistant completion. Authorization headers are never recorded. The JSONL is
 * local runtime state and must be scrubbed by scripts/04_prepare_dataset.py
 * before it reaches a dataset.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const TRACE_SCHEMA = 'kiln.trace.v1';
const DEFAULT_FILE = '.kiln/training/traces.jsonl';
const DEFAULT_MAX_TEXT = 200_000;

function clean(value, limit = DEFAULT_MAX_TEXT) {
  return String(value ?? '').slice(0, limit);
}

function roleForSystem(system) {
  const text = String(system || '');
  if (text.includes('planner for Kiln')) return 'planner';
  if (text.includes('builder for Kiln')) return 'builder';
  if (text.includes('debugger for Kiln')) return 'debugger';
  if (text.includes('research teacher for Kiln')) return 'teacher';
  return 'unknown';
}

function contentOf(payload) {
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === 'string' ? part : part?.text || '')).join('');
  }
  return '';
}

function messageContent(body, index) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  return clean(messages[index]?.content ?? '');
}

/**
 * Create a logger with a `fetch` function suitable for `createModelAdapters`
 * and an `onEvent` callback suitable for `createOrchestrator`.
 */
export function createTraceLogger({
  file = DEFAULT_FILE,
  runId = crypto.randomUUID(),
  fetchImpl,
  maxText = DEFAULT_MAX_TEXT,
  now = () => new Date(),
} = {}) {
  if (typeof fetchImpl !== 'function' && typeof globalThis.fetch !== 'function') {
    throw new Error('createTraceLogger requires a fetch implementation');
  }
  const baseFetch = fetchImpl || globalThis.fetch.bind(globalThis);
  const target = path.resolve(file);
  let call = 0;
  let event = 0;
  let closed = false;

  fs.mkdirSync(path.dirname(target), { recursive: true });

  function write(record) {
    if (closed) return;
    const line = JSON.stringify({
      schema: TRACE_SCHEMA,
      run_id: runId,
      at: now().toISOString(),
      ...record,
    });
    try {
      fs.appendFileSync(target, `${line}\n`, 'utf8');
    } catch (error) {
      // Training capture must never fail the user's build.
      if (process.env.KILN_TRACE_DEBUG === '1') {
        console.error(`trace logger write failed: ${error instanceof Error ? error.message : error}`);
      }
    }
  }

  async function fetch(input, init = {}) {
    const started = Date.now();
    const index = ++call;
    let body = null;
    try {
      body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body || null;
    } catch {
      body = null;
    }
    const system = messageContent(body, 0);
    const user = messageContent(body, 1);
    const url =
      typeof input === 'string'
        ? input
        : input && typeof input.url === 'string'
          ? input.url
          : String(input);
    try {
      const response = await baseFetch(input, init);
      let payload = null;
      try {
        payload = await response.clone().json();
      } catch {
        payload = null;
      }
      const assistant = clean(contentOf(payload), maxText);
      write({
        type: 'model_call',
        call: index,
        role: roleForSystem(system),
        model: clean(body?.model, 200),
        url: clean(url, 1_000),
        status: response.status,
        duration_ms: Date.now() - started,
        temperature: body?.temperature ?? null,
        max_tokens: body?.max_tokens ?? null,
        system: clean(system, maxText),
        user: clean(user, maxText),
        assistant,
        messages: [
          { role: 'system', content: clean(system, maxText) },
          { role: 'user', content: clean(user, maxText) },
          { role: 'assistant', content: assistant },
        ],
        usage: payload?.usage || null,
      });
      return response;
    } catch (error) {
      write({
        type: 'model_error',
        call: index,
        role: roleForSystem(system),
        model: clean(body?.model, 200),
        url: clean(url, 1_000),
        duration_ms: Date.now() - started,
        error: error instanceof Error ? error.message : String(error),
        system: clean(system, maxText),
        user: clean(user, maxText),
      });
      throw error;
    }
  }

  function onEvent(value) {
    const type = String(value?.type || 'event').slice(0, 80);
    write({
      type: 'event',
      event: {
        ...value,
        type,
        // Everything in an orchestrator event is bounded already, but cap
        // nested strings here too so a provider cannot inflate the file.
        ...(value?.blueprint ? { blueprint: value.blueprint } : {}),
      },
      event_seq: ++event,
    });
  }

  return {
    file: target,
    runId,
    fetch,
    onEvent,
    get calls() {
      return call;
    },
    get events() {
      return event;
    },
    close() {
      closed = true;
    },
  };
}

export default createTraceLogger;
