// Supplementary diagnostics for v0.0.3 (not part of the frozen eval reports).
const WORKER = 'http://127.0.0.1:8788';
const RUNTIME = 'http://127.0.0.1:18080/v1';

async function workerChat(content) {
  const started = Date.now();
  const response = await fetch(`${WORKER}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content }] }),
    signal: AbortSignal.timeout(600000),
  });
  const text = await response.text();
  let reply = '';
  let meta = null;
  for (const line of text.split('\n')) {
    if (!line.startsWith('data:')) continue;
    try {
      const event = JSON.parse(line.slice(5).trim());
      if (event.text) reply += event.text;
      if (event.meta) meta = event.meta;
    } catch { /* ignore */ }
  }
  return { status: response.status, ms: Date.now() - started, reply: reply.trim(), meta: meta ? { model: meta.model, via: meta.via, personality: meta.personality, budget: meta.budget } : null };
}

async function directChat(content, maxTokens) {
  const started = Date.now();
  const response = await fetch(`${RUNTIME}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'kiln-local', messages: [{ role: 'user', content }], max_tokens: maxTokens, temperature: 0.3 }),
    signal: AbortSignal.timeout(600000),
  });
  const data = await response.json();
  return { status: response.status, ms: Date.now() - started, finishReason: data?.choices?.[0]?.finish_reason, usage: data?.usage || null, reply: String(data?.choices?.[0]?.message?.content || '').trim() };
}

const out = [];
out.push('Supplementary diagnostics (2026-12-22) — NOT part of the frozen eval reports.');
out.push('');
out.push('Probe A: identity prompt via Worker /api/chat (Kiln system prompt applied), message "Introduce yourself in two sentences."');
const a = await workerChat('Introduce yourself in two sentences.');
out.push(JSON.stringify(a, null, 2));
out.push('');
out.push('Probe B: bat-ball task directly against llama-server with max_tokens 512 (frozen run used 128).');
const b = await directChat('A bat and a ball cost $1.10 in total. The bat costs $1.00 more than the ball. How much does the ball cost?', 512);
out.push(JSON.stringify(b, null, 2));
console.log(out.join('\n'));
