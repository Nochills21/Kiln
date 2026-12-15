import assert from 'node:assert/strict';
import test from 'node:test';
import { selectSkillContext } from '../agent/skills/registry.mjs';

const cases = [
  {
    name: 'chart creation',
    brief: 'Create a publication-quality chart showing monthly revenue trends from this CSV.',
    expected: 'anthropics/create-viz',
    forbidden: 'anthropics/seo-audit',
  },
  {
    name: 'technical SEO audit',
    brief: 'Run a technical SEO audit and find keyword gaps and content opportunities for this website.',
    expected: 'anthropics/seo-audit',
    forbidden: 'anthropics/create-viz',
  },
  {
    name: 'dataset profiling',
    brief: 'Profile this new CSV dataset: missing values, duplicate rows, column types and distributions.',
    expected: 'anthropics/explore-data',
  },
  {
    name: 'statistical inference',
    brief: 'Test whether the difference between two treatment groups is statistically significant.',
    expected: 'anthropics/statistical-analysis',
  },
  {
    name: 'Expo mobile implementation',
    brief: 'Build an Expo app with React Native navigation and native iOS and Android screens.',
    expected: 'expo/expo-overview',
  },
];

test('SkillForge benchmark selects the expected specialist for distinct building tasks', () => {
  const results = cases.map((entry) => {
    const result = selectSkillContext({ brief: entry.brief, maxSkills: 3 });
    const ids = result.selected.map((skill) => skill.id);
    return { ...entry, ids, result };
  });

  const misses = results.filter((entry) => !entry.ids.includes(entry.expected));
  assert.deepEqual(
    misses.map((entry) => ({ task: entry.name, expected: entry.expected, selected: entry.ids })),
    [],
    'every benchmark task should load its expected specialist',
  );

  for (const entry of results) {
    assert.ok(entry.ids.includes('anthropics/testing-strategy'), entry.name + ': baseline testing guidance missing');
    assert.ok(entry.result.context.length <= 18_000, entry.name + ': context budget exceeded');
    if (entry.forbidden) {
      assert.ok(!entry.ids.includes(entry.forbidden), entry.name + ': unrelated specialist was activated');
    }
  }
});

test('generic code maintenance does not activate an unrelated domain specialist', () => {
  const result = selectSkillContext({
    brief: 'Refactor a small pure utility function without changing its behaviour.',
    maxSkills: 3,
  });
  const ids = result.selected.map((skill) => skill.id);
  assert.deepEqual(ids, ['anthropics/testing-strategy']);
});
