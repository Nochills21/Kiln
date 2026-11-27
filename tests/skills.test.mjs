import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { isSkillBatch, readSkillCurriculum, readTopicBank, skillTopic } from '../scripts/skills.mjs';

test('the shipped curriculum has unique, usable skills', () => {
  const skills = readSkillCurriculum(process.cwd());
  assert.ok(skills.length >= 6, `expected at least 6 skills, got ${skills.length}`);

  const ids = new Set();
  for (const skill of skills) {
    assert.match(skill.id, /^[a-z0-9-]+$/);
    assert.ok(!ids.has(skill.id), `duplicate skill id ${skill.id}`);
    ids.add(skill.id);
    assert.ok(skill.goal.length > 20, `${skill.id} needs a concrete goal`);
    assert.ok(skill.drills.length >= 3, `${skill.id} needs at least 3 drills`);
    for (const drill of skill.drills) {
      assert.match(drill, /\?$/, `${skill.id} drill is not a question: ${drill}`);
    }
  }
});

test('the topic bank is large enough to keep daily batches distinct', () => {
  const topics = readTopicBank(process.cwd());
  assert.ok(topics.length >= 100, `expected at least 100 topics, got ${topics.length}`);
  assert.equal(new Set(topics).size, topics.length, 'topic bank contains duplicates');
  for (const topic of topics) assert.ok(topic.length >= 12, `topic too short: ${topic}`);
});

test('a skill topic carries the goal and anchor drills to the teacher', () => {
  const [skill] = readSkillCurriculum(process.cwd());
  const topic = skillTopic(skill);
  assert.ok(topic.includes(skill.name));
  assert.ok(topic.includes(skill.goal));
  assert.ok(topic.includes(skill.drills[0]));
  assert.ok(topic.includes('worked example'));
});

test('skill batches start with the first batch and repeat on schedule', () => {
  assert.equal(isSkillBatch(1, 2, 7), true);
  assert.equal(isSkillBatch(2, 2, 7), false);
  assert.equal(isSkillBatch(3, 2, 7), true);
  assert.equal(isSkillBatch(3, 3, 7), false);
  assert.equal(isSkillBatch(4, 3, 7), true);
  assert.equal(isSkillBatch(1, 1, 7), true);
  assert.equal(isSkillBatch(2, 1, 7), true);
  assert.equal(isSkillBatch(1, 0, 7), false);
  assert.equal(isSkillBatch(1, 2, 0), false);
});

test('a missing or broken curriculum degrades to no skills', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-skills-'));
  try {
    assert.deepEqual(readSkillCurriculum(dir), []);
    assert.deepEqual(readTopicBank(dir), []);
    fs.mkdirSync(path.join(dir, 'model'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'model', 'skills.json'), '{not json', 'utf8');
    fs.writeFileSync(path.join(dir, 'model', 'topics.json'), '{not json', 'utf8');
    assert.deepEqual(readSkillCurriculum(dir), []);
    assert.deepEqual(readTopicBank(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
