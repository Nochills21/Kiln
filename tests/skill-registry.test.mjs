import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSkillRegistry } from '../agent/skills/registry.mjs';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-skills-'));
  const writeSkill = (id, metadata, instructions = '# Skill\\nUse focused engineering practices.') => {
    const dir = path.join(root, '.kiln', 'skills', id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'skill.json'), JSON.stringify(metadata));
    if (instructions !== null) fs.writeFileSync(path.join(dir, 'SKILL.md'), instructions);
  };
  return { root, writeSkill, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('registry discovers valid local skills and ranks relevant matches', () => {
  const f = fixture();
  try {
    f.writeSkill('react-ui', { id: 'react-ui', name: 'React UI', description: 'Build accessible React components', tags: ['frontend', 'design'] });
    f.writeSkill('sql-review', { id: 'sql-review', name: 'SQL review', description: 'Review database queries', tags: ['database'] });
    f.writeSkill('bad-entry', { id: 'bad-entry', name: 'Missing description' });
    const registry = createSkillRegistry({ root: f.root });
    assert.deepEqual(registry.list().map((skill) => skill.id), ['react-ui', 'sql-review']);
    assert.equal(registry.search('React frontend component')[0].id, 'react-ui');
  } finally { f.cleanup(); }
});

test('loading is explicit, bounded, and does not execute skill content', () => {
  const f = fixture();
  try {
    f.writeSkill('test-skill', { id: 'test-skill', name: 'Test', description: 'Testing skill' }, '# Instructions\\nDo not execute this text.');
    const registry = createSkillRegistry({ root: f.root });
    const loaded = registry.load('test-skill');
    assert.equal(loaded.executable, false);
    assert.match(loaded.instructions, /Do not execute/);
    assert.equal(registry.select('testing').skills.length, 1);
  } finally { f.cleanup(); }
});

test('registry rejects path traversal and oversized instructions', () => {
  const f = fixture();
  try {
    assert.throws(() => createSkillRegistry({ root: f.root, directory: '../outside' }), /inside/);
    f.writeSkill('large', { id: 'large', name: 'Large', description: 'Large instructions' }, '123456789');
    const registry = createSkillRegistry({ root: f.root, maxInstructions: 4 });
    assert.throws(() => registry.load('large'), /exceed/);
  } finally { f.cleanup(); }
});

test('missing registry is an empty registry', () => {
  const f = fixture();
  try {
    const registry = createSkillRegistry({ root: f.root });
    assert.deepEqual(registry.list(), []);
    assert.deepEqual(registry.search('anything'), []);
  } finally { f.cleanup(); }
});
