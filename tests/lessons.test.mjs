import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const dir = path.join(process.cwd(), 'model', 'lessons');

for (const file of fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith('.json')) : []) {
  test(`lesson ${file} is valid training data`, () => {
    const body = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    const pairs = Array.isArray(body) ? body : body?.pairs;
    assert.ok(Array.isArray(pairs) && pairs.length > 0, 'lesson needs a non-empty pairs array');

    const seen = new Set();
    for (const [index, pair] of pairs.entries()) {
      const label = `${file} pair ${index + 1}`;
      assert.equal(typeof pair?.prompt, 'string', `${label}: prompt must be a string`);
      assert.equal(typeof pair?.answer, 'string', `${label}: answer must be a string`);

      const prompt = pair.prompt.trim();
      const words = prompt.split(/\s+/).length;
      assert.ok(prompt.endsWith('?'), `${label}: prompt must be a question`);
      assert.ok(words >= 5 && words <= 14, `${label}: prompt must be 5-14 words, got ${words}`);
      assert.ok(prompt.length <= 240, `${label}: prompt is too long`);

      const answer = pair.answer.trim();
      assert.ok(answer.length >= 40 && answer.length <= 700, `${label}: answer length out of range`);

      const key = prompt.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      assert.ok(!seen.has(key), `${label}: duplicate prompt`);
      seen.add(key);
    }
  });
}
