/**
 * Local Workers AI teacher for corpus growth.
 *
 * `wrangler dev` runs this on 127.0.0.1 and proxies the AI binding to the
 * account, so no API token is stored in the project. scripts/grow-corpus.mjs
 * posts a topic here and appends the returned pairs to model/corpus.json.
 */

const SYSTEM = [
  'You write training data for a small model that answers web development questions in two or three short, concrete sentences.',
  'Everything must be about building websites and web applications: HTML, CSS, JavaScript, TypeScript, frameworks, accessibility, performance, security, deployment, and web UX.',
  'Rules: plain English, no filler, no exclamation marks, no marketing voice.',
  'Each question must be a complete question of 6 to 14 words ending with a question mark, phrased like a developer typing into a chat product.',
  'Answers name the concrete mechanism or step, and mention the common mistake when there is one.',
  'Questions must not repeat each other. Always answer with a single JSON object and nothing else.',
].join(' ');

function parsePairs(content) {
  const cleaned = String(content || '').replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const candidates = [cleaned];
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start !== -1 && end > start) candidates.push(cleaned.slice(start, end + 1));
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (Array.isArray(parsed?.pairs)) return parsed.pairs;
    } catch {
      /* try the next shape */
    }
  }
  return [];
}

export default {
  async fetch(request, env) {
    if (request.method === 'GET') return Response.json({ ok: true, model: env.MODEL || 'default' });
    if (request.method !== 'POST') return new Response('POST only', { status: 405 });

    let body;
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: 'invalid_json' }, { status: 400 });
    }

    const topic = String(body?.topic || '').trim();
    const count = Math.max(1, Math.min(24, Number(body?.count) || 12));
    if (!topic) return Response.json({ error: 'topic_required' }, { status: 400 });

    const model = env.MODEL || '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
    const result = await env.AI.run(model, {
      messages: [
        { role: 'system', content: SYSTEM },
        {
          role: 'user',
          content:
            `Write ${count} new question/answer pairs about "${topic}". ` +
            'Return JSON: {"pairs":[{"prompt":"...","answer":"..."}]}. ' +
            'Keep every pair in web development. Do not repeat a question.',
        },
      ],
      max_tokens: 5000,
      temperature: 0.8,
    });

    const content = result?.response ?? result?.choices?.[0]?.message?.content ?? '';
    return Response.json({ pairs: parsePairs(content) });
  },
};
