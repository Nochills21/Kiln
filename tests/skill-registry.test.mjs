import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadSkillLibrary, selectSkillContext, skillLibrarySummary } from '../agent/skills/registry.mjs';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-skillforge-'));
  const base = path.join(root, 'kiln-convio-research');
  const skills = path.join(base, 'skills');
  fs.mkdirSync(skills, { recursive: true });
  fs.mkdirSync(path.join(base, 'compatibility'), { recursive: true });
  return { root, base, skills };
}

function addSkill(project, slug, manifest, body) {
  const directory = path.join(project.skills, slug);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'skill.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(directory, 'SKILL.md'), body);
}

const native = (id, name, pack, extras = {}) => ({
  id, name, version: '1.0.0', license: 'Apache-2.0', author: 'test',
  compatiblePacks: [pack], ...extras,
});

test('loads only complete native skill packages and reports malformed folders', (t) => {
  const project = fixture();
  t.after(() => fs.rmSync(project.root, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(project.base, 'compatibility', 'IMPORT_MATRIX.json'),
    JSON.stringify({ classified: [
      { id: 'anthropics/testing-strategy', class: 'NATIVE_IMPORT' },
      { id: 'browserbase/company-research', class: 'MCP_DEPENDENCY' },
    ] }),
  );
  addSkill(project, 'testing', native('anthropics/testing-strategy', 'Testing Strategy', 'testing'),
    '---\nname: testing-strategy\ndescription: Design tests and test plans.\n---\n# Testing Strategy\nTest unit and integration behaviour.');
  addSkill(project, 'browserbase', native('browserbase/company-research', 'Company Research', 'data-science',
    { dependencies: [{ name: 'browse CLI', server: 'remote:test' }] }),
    '# Company Research\nUse external search tools.');
  fs.mkdirSync(path.join(project.skills, 'broken'));

  const result = loadSkillLibrary({ root: project.root });
  assert.equal(result.skills.length, 1);
  assert.equal(result.skills[0].id, 'anthropics/testing-strategy');
  assert.equal(result.skills[0].description, 'Design tests and test plans.');
  assert.equal(result.warnings.length, 1);
});

test('selects testing baseline and the relevant specialist without loading unrelated skills', (t) => {
  const project = fixture();
  t.after(() => fs.rmSync(project.root, { recursive: true, force: true }));
  const skills = [
    native('anthropics/testing-strategy', 'Testing Strategy', 'testing'),
    native('expo/expo-overview', 'Expo Overview', 'mobile', {
      description: 'Build mobile apps with Expo and React Native.',
      trigger_hints: ['Expo', 'React Native'],
    }),
    native('anthropics/seo-audit', 'SEO Audit', 'marketing', {
      description: 'Audit website search engine optimization.',
      trigger_hints: ['SEO audit'],
    }),
  ];
  fs.writeFileSync(
    path.join(project.base, 'compatibility', 'IMPORT_MATRIX.json'),
    JSON.stringify({ classified: skills.map((skill) => ({ id: skill.id, class: 'NATIVE_IMPORT' })) }),
  );
  for (const skill of skills) {
    const slug = skill.id.replace('/', '-');
    addSkill(project, slug, skill, `# ${skill.name}\n\nSpecialist instructions for ${skill.name}.`);
  }

  const selected = selectSkillContext({
    root: project.root,
    brief: 'Build an Expo React Native app for iOS and Android.',
    maxSkills: 3,
  });
  assert.deepEqual(selected.selected.map((skill) => skill.id), [
    'anthropics/testing-strategy',
    'expo/expo-overview',
  ]);
  assert.match(selected.context, /Specialist instructions for Expo Overview/);
  assert.doesNotMatch(selected.context, /Specialist instructions for SEO Audit/);
});

test('selection obeys skill-count and context budgets', (t) => {
  const project = fixture();
  t.after(() => fs.rmSync(project.root, { recursive: true, force: true }));
  const skill = native('anthropics/testing-strategy', 'Testing Strategy', 'testing');
  fs.writeFileSync(
    path.join(project.base, 'compatibility', 'IMPORT_MATRIX.json'),
    JSON.stringify({ classified: [{ id: skill.id, class: 'NATIVE_IMPORT' }] }),
  );
  addSkill(project, 'testing', skill, '# Testing\n\n' + 'test guidance '.repeat(1000));

  const selected = selectSkillContext({ root: project.root, brief: 'Add tests', maxSkills: 1, maxContextChars: 1600 });
  assert.equal(selected.selected.length, 1);
  assert.ok(selected.context.length <= 1600);
  assert.equal(skillLibrarySummary({ root: project.root }).available, 1);
});

test('the audited repository exposes exactly the six native Convio imports', () => {
  const summary = skillLibrarySummary({ root: process.cwd() });
  assert.equal(summary.available, 6);
  assert.deepEqual(
    summary.skills.map((skill) => skill.id).sort(),
    [
      'anthropics/create-viz',
      'anthropics/explore-data',
      'anthropics/seo-audit',
      'anthropics/statistical-analysis',
      'anthropics/testing-strategy',
      'expo/expo-overview',
    ].sort(),
  );
});

test('does not resolve a skill directory outside the configured project root', (t) => {
  const project = fixture();
  t.after(() => fs.rmSync(project.root, { recursive: true, force: true }));
  const result = loadSkillLibrary({ root: project.root, skillsPath: '../outside' });
  assert.equal(result.skills.length, 0);
});
