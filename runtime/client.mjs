/**
 * Kiln local runtime client.
 *
 * Talks to a loopback OpenAI-compatible server (llama.cpp `llama-server`)
 * serving the Kiln model. No node built-ins: this module runs in the Worker,
 * in Node scripts and in tests. Remote endpoints are refused; there is no
 * cloud fallback.
 */

export class RuntimeError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.name = 'RuntimeError';
    this.code = code;
    this.status = status;
  }
}

export function isLoopbackHost(host) {
  const name = String(host || '').replace(/^\[|\]$/g, '').toLowerCase();
  return name === 'localhost' || name === '::1' || name.endsWith('.localhost') || /^127\./.test(name);
}

export function resolveRuntimeConfig(env = {}) {
  const raw = String(env?.KILN_RUNTIME_URL || 'http://127.0.0.1:18080/v1').trim();
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new RuntimeError('invalid_endpoint', 'KILN_RUNTIME_URL is not a valid URL.');
  }
  if (url.protocol !== 'http:' || !isLoopbackHost(url.hostname) || url.username || url.password) {
    throw new RuntimeError(
      'invalid_endpoint',
      'The Kiln runtime must be a loopback HTTP endpoint (127.0.0.1 or localhost). Remote model endpoints are refused.',
    );
  }
  const timeoutRaw = Number(env?.KILN_RUNTIME_TIMEOUT_MS);
  return {
    baseUrl: url.toString().replace(/\/+$/, ''),
    model: String(env?.KILN_RUNTIME_MODEL || 'kiln-local').trim() || 'kiln-local',
    apiKey: String(env?.KILN_RUNTIME_API_KEY || ''),
    timeoutMs: Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? Math.trunc(timeoutRaw) : 120_000,
  };
}

function authHeaders(config) {
  return config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {};
}

function messageForFailure(code, detail = '') {
  const suffix = detail ? ` (${detail})` : '';
  switch (code) {
    case 'invalid_endpoint':
      return 'Kiln refused the runtime endpoint. Set KILN_RUNTIME_URL to a loopback address such as http://127.0.0.1:18080/v1.';
    case 'runtime_unreachable':
      return `Kiln's local model runtime is not running${suffix}. Start it with "npm run runtime:serve" after fetching the model, then try again.`;
    case 'model_missing':
      return `Kiln's model file is missing${suffix}. Run "npm run model:fetch-gguf" to download the pinned Qwen3-14B-Base GGUF, then start the runtime.`;
    case 'upstream_error':
      return `The local model runtime returned an error${suffix}. Check the runtime log (npm run runtime:doctor).`;
    case 'context_too_long':
      return 'This conversation is longer than the local model context. Start a new chat or remove older turns.';
    case 'aborted':
      return 'Generation was stopped.';
    default:
      return `Kiln's local model is unavailable${suffix}.`;
  }
}

export function modelUnavailableMessage(code, detail = '') {
  return messageForFailure(code, detail);
}

async function fetchWithTimeout(fetchImpl, url, options, timeoutMs, outerSignal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  if (outerSignal) {
    if (outerSignal.aborted) controller.abort();
    else outerSignal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    // Workers (workerd) rejects redirect: 'error' unless a compatibility flag is
    // on, so refuse redirects explicitly after a manual fetch instead. The
    // loopback runtime must never send the request to another origin.
    const response = await fetchImpl(url, { ...options, redirect: 'manual', signal: controller.signal });
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      throw new TypeError('local runtime redirected the request; redirects are refused');
    }
    return response;
  } finally {
    clearTimeout(timer);
    if (outerSignal) outerSignal.removeEventListener('abort', onAbort);
  }
}

/** Check whether the local runtime is reachable and lists a model. */
export async function checkRuntime(env = {}, { fetchImpl = fetch, timeoutMs = 1500 } = {}) {
  let config;
  try {
    config = resolveRuntimeConfig(env);
  } catch (error) {
    return { ok: false, error: error.code || 'invalid_endpoint', message: modelUnavailableMessage(error.code || 'invalid_endpoint') };
  }
  try {
    const response = await fetchWithTimeout(
      fetchImpl,
      `${config.baseUrl}/models`,
      { method: 'GET', headers: authHeaders(config) },
      timeoutMs,
    );
    if (!response.ok) {
      return { ok: false, error: 'upstream_error', status: response.status, baseUrl: config.baseUrl, message: modelUnavailableMessage('upstream_error', `HTTP ${response.status}`) };
    }
    const data = await response.json().catch(() => ({}));
    const ids = Array.isArray(data?.data) ? data.data.map((entry) => entry?.id).filter(Boolean) : [];
    return { ok: true, baseUrl: config.baseUrl, model: ids[0] || config.model, models: ids };
  } catch (error) {
    const code = error?.name === 'AbortError' ? 'runtime_unreachable' : 'runtime_unreachable';
    return { ok: false, error: code, baseUrl: config.baseUrl, message: modelUnavailableMessage(code) };
  }
}

function buildBody(config, { messages, maxTokens, temperature, stream }) {
  const body = {
    model: config.model,
    messages,
    stream,
    max_tokens: maxTokens,
    temperature,
  };
  if (stream) body.stream_options = { include_usage: true };
  return JSON.stringify(body);
}

/**
 * Stream text deltas from the local runtime.
 * Yields {type:'text', text}, {type:'reasoning', text}, {type:'usage', usage}
 * and {type:'done', finishReason}.
 */
export async function* streamRuntimeChat({
  messages,
  env = {},
  fetchImpl = fetch,
  signal,
  maxTokens = 512,
  temperature = 0.7,
} = {}) {
  const config = resolveRuntimeConfig(env);
  let response;
  try {
    response = await fetchWithTimeout(
      fetchImpl,
      `${config.baseUrl}/chat/completions`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...authHeaders(config) },
        body: buildBody(config, { messages, maxTokens, temperature, stream: true }),
      },
      config.timeoutMs,
      signal,
    );
  } catch (error) {
    if (error?.name === 'AbortError') {
      if (signal?.aborted) throw new RuntimeError('aborted', modelUnavailableMessage('aborted'));
      throw new RuntimeError('runtime_unreachable', modelUnavailableMessage('runtime_unreachable'));
    }
    throw new RuntimeError('runtime_unreachable', modelUnavailableMessage('runtime_unreachable'));
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    let code = 'upstream_error';
    if (/model.*(not found|missing|no such)|failed to load model/i.test(detail)) code = 'model_missing';
    if (/context/i.test(detail) && /exceed|too long|overflow/i.test(detail)) code = 'context_too_long';
    throw new RuntimeError(code, modelUnavailableMessage(code, `HTTP ${response.status}`), response.status);
  }

  const contentType = String(response.headers?.get?.('content-type') || '');
  if (contentType.includes('application/json') || !response.body) {
    const data = await response.json();
    const choice = data?.choices?.[0];
    if (choice?.message?.reasoning_content) yield { type: 'reasoning', text: String(choice.message.reasoning_content) };
    if (choice?.message?.content) yield { type: 'text', text: String(choice.message.content) };
    if (data?.usage) yield { type: 'usage', usage: data.usage };
    yield { type: 'done', finishReason: choice?.finish_reason || 'stop' };
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finishReason = 'stop';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      let event;
      try {
        event = JSON.parse(payload);
      } catch {
        continue;
      }
      const choice = event?.choices?.[0];
      const delta = choice?.delta || {};
      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
        yield { type: 'reasoning', text: delta.reasoning_content };
      }
      if (typeof delta.content === 'string' && delta.content) {
        yield { type: 'text', text: delta.content };
      }
      if (choice?.finish_reason) finishReason = choice.finish_reason;
      if (event?.usage) yield { type: 'usage', usage: event.usage };
    }
  }
  yield { type: 'done', finishReason };
}

/** Non-streaming completion for evaluation, the agent and the CLI. */
export async function chatRuntime({ messages, env = {}, fetchImpl = fetch, signal, maxTokens = 1024, temperature = 0.7 } = {}) {
  const config = resolveRuntimeConfig(env);
  let response;
  try {
    response = await fetchWithTimeout(
      fetchImpl,
      `${config.baseUrl}/chat/completions`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...authHeaders(config) },
        body: buildBody(config, { messages, maxTokens, temperature, stream: false }),
      },
      config.timeoutMs,
      signal,
    );
  } catch (error) {
    if (error?.name === 'AbortError' && signal?.aborted) throw new RuntimeError('aborted', modelUnavailableMessage('aborted'));
    throw new RuntimeError('runtime_unreachable', modelUnavailableMessage('runtime_unreachable'));
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    let code = 'upstream_error';
    if (/model.*(not found|missing|no such)|failed to load model/i.test(detail)) code = 'model_missing';
    if (/context/i.test(detail) && /exceed|too long|overflow/i.test(detail)) code = 'context_too_long';
    throw new RuntimeError(code, modelUnavailableMessage(code, `HTTP ${response.status}`), response.status);
  }
  const data = await response.json();
  const choice = data?.choices?.[0];
  return {
    text: String(choice?.message?.content || ''),
    reasoning: String(choice?.message?.reasoning_content || ''),
    usage: data?.usage || null,
    finishReason: choice?.finish_reason || 'stop',
    model: data?.model || config.model,
  };
}
