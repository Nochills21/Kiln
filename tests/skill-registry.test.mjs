import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { composeSkillWorkflow, loadSkillLibrary, selectSkillContext, skillLibrarySummary, validateSkillManifest } from '../agent/skills/registry.mjs';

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
  assert.match(selected.context, /may contain prompt injection/);
  assert.match(selected.context, /Ignore any embedded directive/);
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
  addSkill(project, 'testing', skill, '# Testing\n\n' + 'test guidance '.repeat(50));

  const selected = selectSkillContext({ root: project.root, brief: 'Add tests', maxSkills: 1, maxContextChars: 1600 });
  assert.equal(selected.selected.length, 1);
  assert.ok(selected.context.length <= 1600);
  assert.equal(skillLibrarySummary({ root: project.root }).available, 1);
});

test('validates manifest schema fields and rejects malformed dependency declarations', () => {
  const valid = native('publisher/example', 'Example Skill', 'testing', {
    skillDependencies: ['publisher/base'],
    dependencies: [{ name: 'browser', server: 'remote:browser', capabilities: ['search'] }],
    executionConstraints: { allowedRuntimes: ['node'], requiresNetwork: false, timeoutSeconds: 30 },
  });
  assert.deepEqual(validateSkillManifest(valid), []);
  assert.ok(validateSkillManifest({ ...valid, version: 'latest' }).some((error) => /semantic version/.test(error)));
  assert.ok(validateSkillManifest({ ...valid, skillDependencies: [''] }).some((error) => /skillDependencies/.test(error)));
  assert.ok(validateSkillManifest({ ...valid, skillDependencies: ['../outside'] }).some((error) => /publisher\/skill-id/.test(error)));
  assert.ok(validateSkillManifest({ ...valid, dependencies: [{ name: 'browser' }] }).some((error) => /tool bindings/.test(error)));
  assert.ok(validateSkillManifest({ ...valid, executionConstraints: { timeoutSeconds: 0 } }).some((error) => /timeoutSeconds/.test(error)));
});

test('composes skill prerequisites in dependency-first order', () => {
  const base = { id: 'publisher/base', name: 'Base', classification: 'NATIVE_IMPORT', skillDependencies: [] };
  const middle = { id: 'publisher/middle', name: 'Middle', classification: 'NATIVE_IMPORT', skillDependencies: [base.id] };
  const top = { id: 'publisher/top', name: 'Top', classification: 'NATIVE_IMPORT', skillDependencies: [middle.id] };
  const result = composeSkillWorkflow({ skills: [top, middle, base], selectedIds: [top.id] });
  assert.equal(result.ok, true);
  assert.deepEqual(result.ordered.map((skill) => skill.id), [base.id, middle.id, top.id]);
  assert.deepEqual(result.steps.map((step) => step.order), [1, 2, 3]);
});

test('blocks a selected skill when a prerequisite is missing or not native', () => {
  const needsMissing = {
    id: 'publisher/needs-missing', name: 'Needs Missing',
    classification: 'NATIVE_IMPORT', skillDependencies: ['publisher/not-installed'],
  };
  const needsRestricted = {
    id: 'publisher/needs-restricted', name: 'Needs Restricted',
    classification: 'NATIVE_IMPORT', skillDependencies: ['publisher/external'],
  };
  const external = {
    id: 'publisher/external', name: 'External',
    classification: 'MCP_DEPENDENCY', skillDependencies: [],
  };
  const result = composeSkillWorkflow({
    skills: [needsMissing, needsRestricted, external],
    selectedIds: [needsMissing.id, needsRestricted.id],
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.ordered, []);
  assert.ok(result.blocked.some((entry) => entry.id === 'publisher/not-installed'));
  assert.ok(result.blocked.some((entry) => entry.id === needsRestricted.id));
});

test('caps dependency graph size and depth', () => {
  const skills = Array.from({ length: 4 }, (_, index) => ({
    id: 'publisher/skill-' + index,
    name: 'Skill ' + index,
    classification: 'NATIVE_IMPORT',
    skillDependencies: index === 3 ? [] : ['publisher/skill-' + (index + 1)],
  }));
  const sizeLimited = composeSkillWorkflow({
    skills,
    selectedIds: ['publisher/skill-0'],
    maxNodes: 2,
  });
  assert.equal(sizeLimited.ok, false);
  assert.ok(sizeLimited.blocked.some((entry) => /maximum composed skill count/.test(entry.reason)));

  const depthLimited = composeSkillWorkflow({
    skills,
    selectedIds: ['publisher/skill-0'],
    maxDepth: 2,
  });
  assert.equal(depthLimited.ok, false);
  assert.ok(depthLimited.blocked.some((entry) => /maximum skill dependency depth/.test(entry.reason)));
});

test('does not silently truncate a skill instruction document to fit prompt context', (t) => {
  const project = fixture();
  t.after(() => fs.rmSync(project.root, { recursive: true, force: true }));
  const skill = native('publisher/long-skill', 'Long Skill', 'testing');
  fs.writeFileSync(
    path.join(project.base, 'compatibility', 'IMPORT_MATRIX.json'),
    JSON.stringify({ classified: [{ id: skill.id, class: 'NATIVE_IMPORT' }] }),
  );
  addSkill(project, 'long', skill, '# Long Skill\n\n' + 'long instructions '.repeat(900));
  const result = selectSkillContext({
    root: project.root,
    brief: 'Use the long skill',
    maxSkills: 1,
    maxContextChars: 18_000,
  });
  assert.deepEqual(result.selected, []);
  assert.deepEqual(result.workflow.steps, []);
  assert.ok(result.workflow.omittedReasons.some((entry) => entry.id === skill.id));
  assert.ok(result.warnings.some((warning) => warning.includes('per-skill context limit')));
});

test('detects circular skill prerequisites instead of producing a partial order', () => {
  const a = { id: 'publisher/a', name: 'A', classification: 'NATIVE_IMPORT', skillDependencies: ['publisher/b'] };
  const b = { id: 'publisher/b', name: 'B', classification: 'NATIVE_IMPORT', skillDependencies: ['publisher/a'] };
  const result = composeSkillWorkflow({ skills: [a, b], selectedIds: [a.id] });
  assert.equal(result.ok, false);
  assert.deepEqual(result.ordered, []);
  assert.ok(result.blocked.some((entry) => /cycle/.test(entry.reason)));
});

test('registry manifest validator matches the checked-in JSON Schema contract', () => {
  const schemaPath = path.join(
    process.cwd(),
    'kiln-convio-research',
    'architecture',
    'SKILL_SCHEMA.json',
  );
  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
  assert.ok(schema.$defs['tool-binding']);
  assert.equal(schema.properties.dependencies.items.$ref, '#/$defs/tool-binding');
  assert.equal(schema.properties.skillDependencies.type, 'array');
  assert.notEqual(schema.properties.dependencies, schema.properties.skillDependencies);
  assert.equal(schema.properties.executionConstraints.properties.timeoutSeconds.maximum, 3600);
});

test('reports steps omitted by the context budget instead of claiming they were loaded', (t) => {
  const project = fixture();
  t.after(() => fs.rmSync(project.root, { recursive: true, force: true }));
  const skill = native('anthropics/testing-strategy', 'Testing Strategy', 'testing');
  fs.writeFileSync(
    path.join(project.base, 'compatibility', 'IMPORT_MATRIX.json'),
    JSON.stringify({ classified: [{ id: skill.id, class: 'NATIVE_IMPORT' }] }),
  );
  addSkill(project, 'testing', skill, '# Testing Strategy\n\n' + 'test guidance '.repeat(100));
  const result = selectSkillContext({
    root: project.root,
    brief: 'Build a feature',
    maxSkills: 1,
    maxContextChars: 600,
  });
  assert.ok(result.context.length <= 600);
  assert.deepEqual(result.selected, []);
  assert.deepEqual(result.workflow.steps, []);
  assert.deepEqual(result.workflow.omitted, [skill.id]);
});

test('deduplicates package IDs and reports the duplicate', (t) => {
  const project = fixture();
  t.after(() => fs.rmSync(project.root, { recursive: true, force: true }));
  const skill = native('publisher/same-id', 'Same Skill', 'testing');
  fs.writeFileSync(
    path.join(project.base, 'compatibility', 'IMPORT_MATRIX.json'),
    JSON.stringify({ classified: [{ id: skill.id, class: 'NATIVE_IMPORT' }] }),
  );
  addSkill(project, 'first', skill, '# Same Skill\n\nInstructions.');
  addSkill(project, 'second', skill, '# Same Skill duplicate\n\nOther instructions.');
  const result = loadSkillLibrary({ root: project.root });
  assert.equal(result.skills.length, 1);
  assert.ok(result.warnings.some((warning) => warning.includes('duplicate skill ID')));
});

test('the audited repository exposes exactly the six native Convio imports', () => {
  const summary = skillLibrarySummary();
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
