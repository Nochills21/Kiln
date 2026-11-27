/**
 * Ten unrelated, ordinary questions, fixed before the corpus expansion was
 * written. None is copied from model/corpus.json. This is the check that the
 * model answers questions it was not literally trained on:
 *
 *   node scripts/probe.mjs
 *
 * It prints what the shipped engine actually returns; judging whether an
 * answer is useful is done by reading it, not by a keyword.
 */

import { pipeline } from '@huggingface/transformers';
import { createEngine } from '../worker/engine.js';
import { decodeMemoryVectors } from '../worker/embedding.js';
import memoryPayload from '../model/memory-vectors.js';

export const PROMPTS = [
  'My monstera has brown tips on the newest leaves - what is wrong?',
  'What should I pack for a week in Iceland in March?',
  'How do I stop my dog pulling on the lead?',
  'Why does my laptop battery drain overnight?',
  'How do I dispute a charge on my credit card?',
  'How do I ask for a raise without sounding demanding?',
  'How do I get rid of ants in my kitchen?',
  'What is a simple budget rule for a first job?',
  'My mouth is always dry in the morning - why?',
  'How do I stop my bathroom going mouldy?',
];

const embedder = await pipeline(
  'feature-extraction',
  process.env.KILN_EMBED_MODEL || 'Xenova/bge-small-en-v1.5',
  { dtype: 'q8' },
);
const engine = createEngine(undefined, { memoryVectors: decodeMemoryVectors(memoryPayload) });
const embedded = await embedder(
  PROMPTS.map((prompt) => `Represent this sentence for searching relevant passages: ${prompt}`),
  { pooling: 'mean', normalize: true },
);
const vectors = embedded.tolist();

for (const [index, prompt] of PROMPTS.entries()) {
  const reply = engine.createReply({
    messages: [{ role: 'user', content: prompt }],
    embedding: vectors[index],
  });
  console.log(`\nQ: ${prompt}`);
  console.log(`   ${reply.mode} ${reply.score}${reply.teacher ? ` · ${reply.teacher}` : ''}`);
  console.log(`   ${reply.chunks.join('').trim()}`);
  if (reply.source) console.log(`   memory: ${reply.source}`);
}
