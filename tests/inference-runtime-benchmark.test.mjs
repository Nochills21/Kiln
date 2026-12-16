import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseLinuxProcessMetrics,
  runInferenceRuntimeBenchmark,
  summarizeProcessSamples,
} from '../agent/benchmark/inference-runtime.mjs';

function streamResponse() {
  const events = [
    { choices: [{ delta: { content: 'Kiln local' } }] },
    { choices: [{ delta: { content: ' model test.' } }] },
    { choices: [], usage: { prompt_tokens: 42, completion_tokens: 9 } },
  ];
  const body = events.map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join('')
    + 'data: [DONE]\n\n';
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

test('runtime benchmark measures streamed TTFT and exact token rate when server usage exists', async () => {
  const calls = [];
  const report = await runInferenceRuntimeBenchmark({
    baseUrl: 'http://127.0.0.1:8080/v1',
    model: 'bitnet-reference',
    repetitions: 2,
    promptChars: 512,
    maxTokens: 64,
    fetchImpl: async (url, init) => {
      calls.push({ url, init, body: JSON.parse(init.body) });
      return streamResponse();
    },
  });

  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.url === 'http://127.0.0.1:8080/v1/chat/completions'));
  assert.ok(calls.every((call) => call.init.method === 'POST'));
  assert.ok(calls.every((call) => call.init.redirect === 'error'));
  assert.ok(calls.every((call) => call.body.model === 'bitnet-reference'));
  assert.ok(calls.every((call) => call.body.stream === true));
  assert.ok(calls.every((call) => call.body.stream_options.include_usage === true));
  assert.ok(calls.every((call) => call.body.max_tokens === 64));
  assert.ok(calls.every((call) => call.body.messages[1].content.length > 512));
  assert.notEqual(calls[0].body.messages[1].content, calls[1].body.messages[1].content, 'each repeat varies the prefix to avoid reusing an identical full-prompt cache key');
  assert.equal(report.hostedFallback, false);
  assert.equal(report.summary.requests, 2);
  assert.equal(report.summary.exactTokenRateSamples, 2);
  assert.ok(report.summary.medianTokensPerSecond > 0);
  assert.ok(report.summary.medianTimeToFirstTokenMs >= 0);
  assert.equal(report.results[0].promptTokens, 42);
  assert.equal(report.results[0].completionTokens, 9);
  assert.equal(report.results[0].outputCharacters, 'Kiln local model test.'.length);
  assert.equal(report.serverProcess.measured, false);
  assert.equal(report.serverProcess.cpuSecondsPer1kOutputTokens, null);
});

test('runtime benchmark refuses remote endpoints and invalid model settings', async () => {
  await assert.rejects(
    runInferenceRuntimeBenchmark({ baseUrl: 'https://api.example.com/v1', model: 'x' }),
    /local model endpoint/,
  );
  await assert.rejects(
    runInferenceRuntimeBenchmark({ baseUrl: 'http://127.0.0.1:8080/v1', model: 'bad\nmodel' }),
    /single-line local model id/,
  );
  await assert.rejects(
    runInferenceRuntimeBenchmark({ baseUrl: 'http://127.0.0.1:8080/v1', model: 'x', repetitions: 0 }),
    /repetitions/,
  );
  await assert.rejects(
    runInferenceRuntimeBenchmark({ baseUrl: 'http://127.0.0.1:8080/v1', model: 'x', pid: 0 }),
    /pid/,
  );
});

test('runtime benchmark surfaces server errors without hiding them as performance results', async () => {
  await assert.rejects(
    runInferenceRuntimeBenchmark({
      baseUrl: 'http://127.0.0.1:8080/v1',
      model: 'local-test',
      repetitions: 1,
      fetchImpl: async () => new Response('model not loaded', { status: 503 }),
    }),
    /returned 503: model not loaded/,
  );
});

test('Linux process metrics parser reads resident memory and CPU time', () => {
  const status = ['Name: llama-server', 'VmRSS: 1234 kB', 'Threads: 2'].join('\n');
  const stat = '123 (llama-server) R 1 1 1 0 0 0 0 0 0 0 200 50 0 0 0 0 0 0 0 0';
  const metrics = parseLinuxProcessMetrics(status, stat);
  assert.deepEqual(metrics, {
    rssBytes: 1234 * 1024,
    cpuSeconds: 2.5,
    source: 'procfs',
  });
  assert.equal(parseLinuxProcessMetrics('VmSize: 123 kB', stat), null);
});

test('process sampler summary reports peak RSS and CPU use normalized to one core', () => {
  const result = summarizeProcessSamples([
    { atMs: 0, rssBytes: 100, cpuSeconds: 2, source: 'fixture' },
    { atMs: 500, rssBytes: 180, cpuSeconds: 2.25, source: 'fixture' },
    { atMs: 1000, rssBytes: 150, cpuSeconds: 3, source: 'fixture' },
  ]);
  assert.equal(result.measured, true);
  assert.equal(result.samples, 3);
  assert.equal(result.peakRssGb, Number((180 / 1024 ** 3).toFixed(3)));
  assert.equal(result.cpuSeconds, 1);
  assert.equal(result.averageCpuPercentOfOneCore, 100);
  assert.equal(result.source, 'fixture');
  assert.equal(summarizeProcessSamples([]).measured, false);
});
