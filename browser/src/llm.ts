import type { DistillProposal } from './types.js';

/**
 * Minimal OpenAI-compatible client for the teacher service. Provider SDKs are
 * deliberately avoided: the service only needs chat completions with a JSON
 * response, and keys stay in the Node service, never in the Worker or browser.
 */

export interface ChatJsonOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  system: string;
  user: string;
  timeoutMs?: number;
}

function parseJsonObject(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
    throw new Error('model did not return JSON');
  }
}

export async function chatJson(options: ChatJsonOptions): Promise<unknown> {
  const { baseUrl, apiKey, model, system, user, timeoutMs = 90_000 } = options;
  if (!baseUrl || !apiKey || !model) throw new Error('model baseUrl, apiKey and model are required');
  const endpoint = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const body: Record<string, unknown> = {
    model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    temperature: 0.1,
    max_tokens: 2_000,
    response_format: { type: 'json_object' },
  };

  const call = async (payload: Record<string, unknown>): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(endpoint, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };

  let response = await call(body);
  if (response.status === 400) {
    // Some compatible endpoints reject response_format; retry without it.
    delete body.response_format;
    response = await call(body);
  }
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw new Error(`model call failed (${response.status}): ${detail}`);
  }
  const data = (await response.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error('model returned no content');
  return parseJsonObject(content);
}

export async function chatText(options: ChatJsonOptions & { maxTokens?: number }): Promise<string> {
  const { baseUrl, apiKey, model, system, user, timeoutMs = 90_000, maxTokens = 800 } = options;
  if (!baseUrl || !apiKey || !model) throw new Error('model baseUrl, apiKey and model are required');
  const endpoint = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        temperature: 0.2,
        max_tokens: maxTokens,
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 500);
      throw new Error(`model call failed (${response.status}): ${detail}`);
    }
    const data = (await response.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    const content = data.choices?.[0]?.message?.content;
    if (!content?.trim()) throw new Error('model returned no content');
    return content;
  } finally {
    clearTimeout(timer);
  }
}

/** Optional private-service synthesis for research answers; null when no teacher is configured. */
export function createNemotronTextCompleter():
  | ((input: { system: string; user: string }) => Promise<string>)
  | null {
  const apiKey = process.env.NEMOTRON_API_KEY || process.env.NVIDIA_API_KEY;
  const model = process.env.NEMOTRON_MODEL;
  const baseUrl = process.env.NEMOTRON_BASE_URL || 'https://integrate.api.nvidia.com/v1';
  if (!apiKey || !model) return null;
  return ({ system, user }) =>
    chatText({ baseUrl, apiKey, model, system, user, maxTokens: 800 });
}

export function createNemotronCompleter(): (input: { system: string; user: string }) => Promise<DistillProposal> {
  const apiKey = process.env.NEMOTRON_API_KEY || process.env.NVIDIA_API_KEY;
  const model = process.env.NEMOTRON_MODEL;
  const baseUrl = process.env.NEMOTRON_BASE_URL || 'https://integrate.api.nvidia.com/v1';
  if (!apiKey || !model) {
    throw new Error('Set NEMOTRON_API_KEY (or NVIDIA_API_KEY) and NEMOTRON_MODEL before running the teacher worker.');
  }
  return async ({ system, user }) => {
    const parsed = (await chatJson({ baseUrl, apiKey, model, system, user })) as Partial<DistillProposal>;
    return {
      rootCause: String(parsed.rootCause || '').trim(),
      fixPattern: String(parsed.fixPattern || '').trim(),
      patch: String(parsed.patch || '').trim(),
      confidence: Math.max(0, Math.min(1, Number(parsed.confidence) || 0)),
      libraries: parsed.libraries && typeof parsed.libraries === 'object' ? parsed.libraries : {},
    };
  };
}

export function createDeepSeekCompleter(): (input: { system: string; user: string }) => Promise<string> {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  const model = process.env.DEEPSEEK_MODEL || 'deepseek-chat';
  const baseUrl = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
  if (!apiKey) throw new Error('Set DEEPSEEK_API_KEY before using the DeepSeek patch loop.');
  return async ({ system, user }) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90_000);
    try {
      const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          temperature: 0.2,
        }),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`DeepSeek call failed (${response.status})`);
      const data = (await response.json()) as { choices?: { message?: { content?: string } }[] };
      return data.choices?.[0]?.message?.content || '';
    } finally {
      clearTimeout(timer);
    }
  };
}
