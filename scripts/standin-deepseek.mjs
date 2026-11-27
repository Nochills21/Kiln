/**
 * Test fixture: a DeepSeek-compatible /chat/completions endpoint.
 *
 * It exists only to exercise scripts/distill.mjs without a real API key. It is
 * never imported by the Worker or the client and must not be deployed.
 *
 *   node scripts/standin-deepseek.mjs        # listens on 127.0.0.1:8791
 *
 * The payload deliberately includes malformed and near-duplicate pairs so the
 * pipeline's validation can be observed rejecting them.
 */

import http from 'node:http';

const PAIRS = [
  {
    prompt: 'How much training data does a small model need?',
    answer:
      'Start with a few hundred examples for a narrow task; quality beats volume. A small model improves more from fifty clean pairs than from five thousand noisy ones.',
  },
  {
    prompt: 'How do I evaluate whether my model is good?',
    answer:
      'Hold out a test set you never train on, and score answers against what you would accept. Ten realistic prompts are enough to catch obvious regressions.',
  },
  {
    prompt: 'Why does my model give the same answer to different questions?',
    answer:
      'That usually means the prompt shares no distinctive words with any training pair, so the model falls back to the nearest memory. Add examples that use the words your users actually type.',
  },
  {
    prompt: 'How should I version a trained model?',
    answer:
      'Version the corpus, the weights and the thresholds together, and keep the previous weights until the new ones win on your test set.',
  },
  {
    prompt: 'What is the difference between training and test data?',
    answer:
      'Training data is what the model learns from; test data is what you judge it on. If they overlap, your score only measures memorisation.',
  },
  // Near-duplicate of the first pair: 0.8 token overlap.
  {
    prompt: 'How much training data does a small model require?',
    answer: 'Use a few hundred examples, then add more only where the model fails.',
  },
  // Exact duplicate of an existing corpus prompt.
  {
    prompt: 'What is fine-tuning?',
    answer: 'Fine-tuning continues training an existing model on your own examples.',
  },
  // Malformed entries.
  { prompt: 'How do I make my model faster?', answer: 42 },
  { prompt: '', answer: 'Empty prompts are not usable.' },
  'not an object',
];

// A second batch, used when the requested topic is about feedback/failure cases.
const FEEDBACK_PAIRS = [
  {
    prompt: 'How do I handle a prompt my model does not know?',
    answer:
      'Say so instead of guessing. Kiln returns a not-trained reply and points the user at the training panel, which is more useful than a confident wrong answer.',
  },
  {
    prompt: 'What should I do when users report a wrong answer?',
    answer:
      'Add the prompt they used and the answer you want as a training example, then retrain. Keep the previous weights until the new pair passes your test prompts.',
  },
  {
    prompt: 'How do I collect good training examples from real users?',
    answer:
      'Save the questions people actually type, then write the answer you would send by hand. Ten real questions are worth more than a hundred invented ones.',
  },
  {
    prompt: 'Can the model tell me when it is unsure?',
    answer:
      'Yes. A prompt that shares too few distinctive words with the training data gets the not-trained reply instead of a guess.',
  },
];

// A third batch, used for topics about writing/product copy (the Nemotron run).
const COPY_PAIRS = [
  {
    prompt: 'How do I make product copy sound less like marketing?',
    answer:
      'Cut adjectives and claims; say what the thing does and who it is for. One concrete detail beats three superlatives.',
  },
  {
    prompt: 'How long should a landing page headline be?',
    answer:
      'Short enough to read at a glance: five to eight words. Put the product name and the benefit in the same line.',
  },
  {
    prompt: 'When should I use a serif font in an app?',
    answer:
      'Serif suits long-form reading and editorial headings; sans is safer for dense interfaces. Pick one serif for headings and leave body text alone.',
  },
  {
    prompt: 'How do I write an empty state that is not annoying?',
    answer:
      'Say what will appear here, then give one action that fills it. Skip the illustration if the panel is small.',
  },
];

const server = http.createServer((request, response) => {
  if (request.method !== 'POST' || !request.url.endsWith('/chat/completions')) {
    response.writeHead(404, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { message: 'Not found' } }));
    return;
  }

  let body = '';
  request.on('data', (chunk) => {
    body += chunk;
  });
  request.on('end', () => {
    const wanted = body.toLowerCase();
    const pairs = wanted.includes('copy') ? COPY_PAIRS : wanted.includes('feedback') ? FEEDBACK_PAIRS : PAIRS;
    console.log(`[standin] request ${body.length} bytes, serving ${pairs.length} pairs`);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        id: 'chatcmpl-standin',
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: 'deepseek-flash',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: JSON.stringify({ pairs }) },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 120, completion_tokens: 480, total_tokens: 600 },
      }),
    );
  });
});

server.listen(8791, '127.0.0.1', () => {
  console.log('[standin] DeepSeek-compatible endpoint on http://127.0.0.1:8791');
});
