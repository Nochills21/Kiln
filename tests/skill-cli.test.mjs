import assert from 'node:assert/strict';
import test from 'node:test';
import { runSkillCommand } from '../agent/skills/cli.mjs';

test('lists only native SkillForge imports', () => {
  const result = runSkillCommand(['list']);
  assert.equal(result.ok, true);
  assert.equal(result.available, 6);
  assert.ok(result.skills.every((skill) => skill.classification === 'NATIVE_IMPORT'));
});

test('validates all locally retrieved packages without activating non-native skills', () => {
  const result = runSkillCommand(['validate']);
  assert.equal(result.ok, true, JSON.stringify(result.warnings));
  assert.equal(result.validPackages, 8);
  assert.equal(result.byClassification.NATIVE_IMPORT, 6);
  assert.equal(result.byClassification.ADAPTER_REQUIRED, 1);
  assert.equal(result.byClassification.MCP_DEPENDENCY, 1);
  assert.match(result.note, /not activated/);
});

test('previews skill selection without returning executable operations', () => {
  const result = runSkillCommand(['select', 'Build an Expo React Native app']);
  assert.equal(result.ok, true);
  assert.ok(result.selected.some((skill) => skill.id === 'expo/expo-overview'));
  assert.ok(result.contextChars > 0);
  assert.equal(Object.hasOwn(result, 'commands'), false);
});

test('rejects empty and unknown commands with actionable guidance', () => {
  assert.equal(runSkillCommand(['select']).ok, false);
  assert.match(runSkillCommand(['something-else']).error, /list, validate, or select/);
});
