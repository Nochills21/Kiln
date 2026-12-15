import fs from 'node:fs';
import path from 'node:path';
import { resolveSkillDependencies } from './dependency-resolver.mjs';

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const DEFAULT_MAX_SKILLS = 500;
const DEFAULT_MAX_INSTRUCTIONS = 24_000;

function inside(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function tokens(value) {
  return String(value || '').toLowerCase().match(/[a-z0-9][a-z0-9_-]*/g) || [];
}

function unique(values) {
  return [...new Set(values)];
}

function validateMetadata(metadata, folder) {
  const errors = [];
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    return { ok: false, errors: ['metadata must be an object'] };
  }
  if (typeof metadata.id !== 'string' || !ID_RE.test(metadata.id)) errors.push('id must be a lowercase slug');
  if (metadata.id && metadata.id !== folder) errors.push('metadata id must match its directory name');
  if (typeof metadata.name !== 'string' || !metadata.name.trim()) errors.push('name is required');
  if (typeof metadata.description !== 'string' || !metadata.description.trim()) errors.push('description is required');
  if (metadata.tags !== undefined && (!Array.isArray(metadata.tags) || metadata.tags.some((tag) => typeof tag !== 'string'))) {
    errors.push('tags must be an array of strings');
  }
  if (metadata.dependencies !== undefined && (!Array.isArray(metadata.dependencies) || metadata.dependencies.some((id) => typeof id !== 'string' || !ID_RE.test(id)))) {
    errors.push('dependencies must be an array of skill IDs');
  }
  if (metadata.permissions !== undefined && (!Array.isArray(metadata.permissions) || metadata.permissions.some((permission) => typeof permission !== 'string' || !/^[a-z][a-z0-9]*(?:[.:_-][a-z0-9]+)*$/.test(permission) || permission.includes('*')))) {
    errors.push('permissions must be exact capability identifiers; wildcards are not supported');
  }
  return { ok: errors.length === 0, errors };
}

function scoreSkill(skill, queryTokens) {
  if (!queryTokens.length) return 0;
  const fields = [
    skill.metadata.name,
    skill.metadata.description,
    ...(skill.metadata.tags || []),
    ...(skill.metadata.capabilities || []),
  ];
  const haystack = new Set(tokens(fields.join(' ')));
  let score = 0;
  for (const token of queryTokens) if (haystack.has(token)) score += 1;
  const exact = String(skill.metadata.id).toLowerCase();
  if (queryTokens.some((token) => exact.includes(token))) score += 2;
  return score / Math.max(1, queryTokens.length);
}

/**
 * Local, non-executing skill registry.
 *
 * Layout:
 *   <root>/.kiln/skills/<id>/skill.json
 *   <root>/.kiln/skills/<id>/SKILL.md
 *
 * Discovery reads metadata only. Instructions are loaded explicitly after
 * selection; no skill code is imported or executed by this module.
 */
export function createSkillRegistry({
  root = process.cwd(),
  directory = '.kiln/skills',
  maxSkills = DEFAULT_MAX_SKILLS,
  maxInstructions = DEFAULT_MAX_INSTRUCTIONS,
} = {}) {
  const projectRoot = path.resolve(root);
  const registryRoot = path.resolve(projectRoot, directory);
  if (!inside(projectRoot, registryRoot)) throw new Error('skill directory must stay inside the project root');

  function list() {
    if (!fs.existsSync(registryRoot)) return [];
    const realRoot = fs.realpathSync(registryRoot);
    const entries = fs.readdirSync(realRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, maxSkills);
    const skills = [];
    for (const entry of entries) {
      if (!ID_RE.test(entry.name)) continue;
      const folder = path.join(realRoot, entry.name);
      const metadataPath = path.join(folder, 'skill.json');
      const instructionsPath = path.join(folder, 'SKILL.md');
      try {
        const realFolder = fs.realpathSync(folder);
        if (!inside(realRoot, realFolder)) continue;
        const metadataReal = fs.realpathSync(metadataPath);
        if (!inside(realFolder, metadataReal)) continue;
        const metadata = JSON.parse(fs.readFileSync(metadataReal, 'utf8'));
        const checked = validateMetadata(metadata, entry.name);
        if (!checked.ok) continue;
        const instructionReal = fs.existsSync(instructionsPath) ? fs.realpathSync(instructionsPath) : null;
        const hasInstructions = Boolean(instructionReal && inside(realFolder, instructionReal) && fs.statSync(instructionReal).isFile());
        skills.push({
          id: metadata.id,
          metadata: { ...metadata, tags: unique(metadata.tags || []), capabilities: unique(metadata.capabilities || []) },
          hasInstructions,
        });
      } catch {
        // Invalid, unreadable, or unsafe entries are excluded from discovery.
      }
    }
    return skills;
  }

  function search(query, { limit = 5, minScore = 0.12 } = {}) {
    const queryTokens = unique(tokens(query));
    if (!queryTokens.length) return [];
    return list()
      .map((skill) => ({ ...skill, score: scoreSkill(skill, queryTokens) }))
      .filter((skill) => skill.score >= minScore)
      .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
      .slice(0, Math.max(0, Math.min(20, limit)));
  }

  function load(id) {
    if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error('invalid skill ID');
    const folder = path.join(registryRoot, id);
    const realRoot = fs.realpathSync(registryRoot);
    const realFolder = fs.realpathSync(folder);
    if (!inside(realRoot, realFolder)) throw new Error('skill path escapes registry');
    const metadata = JSON.parse(fs.readFileSync(path.join(realFolder, 'skill.json'), 'utf8'));
    const checked = validateMetadata(metadata, id);
    if (!checked.ok) throw new Error(`invalid skill metadata: ${checked.errors.join('; ')}`);
    const instructionsPath = path.join(realFolder, 'SKILL.md');
    const realInstructions = fs.realpathSync(instructionsPath);
    if (!inside(realFolder, realInstructions) || !fs.statSync(realInstructions).isFile()) {
      throw new Error('skill instructions must be a regular file inside its skill directory');
    }
    const stat = fs.statSync(realInstructions);
    if (stat.size > maxInstructions) throw new Error(`skill instructions exceed ${maxInstructions} bytes`);
    const instructions = fs.readFileSync(realInstructions, 'utf8');
    if (!instructions.trim()) throw new Error('skill instructions are empty');
    return { id, metadata, instructions, source: 'local', executable: false };
  }

  function select(query, { limit = 5, maxTotalChars = 36_000, maxDependencySkills = 30 } = {}) {
    const candidates = search(query, { limit });
    const discovered = list();
    const resolution = resolveSkillDependencies({
      skills: discovered,
      roots: candidates.map((candidate) => candidate.id),
      maxSkills: maxDependencySkills,
    });
    const candidateScores = new Map(candidates.map((candidate) => [candidate.id, candidate.score]));
    const selected = [];
    let used = 0;
    for (const entry of resolution.skills) {
      try {
        const skill = load(entry.id);
        const block = skill.instructions.slice(0, maxInstructions);
        if (used + block.length > maxTotalChars) {
          resolution.errors.push({ code: 'CONTEXT_BUDGET', skill: entry.id, maxTotalChars });
          continue;
        }
        selected.push({ ...skill, instructions: block, score: candidateScores.get(entry.id) ?? 0,
          dependency: !candidateScores.has(entry.id) });
        used += block.length;
      } catch (error) {
        resolution.errors.push({ code: 'SKILL_LOAD_FAILED', skill: entry.id,
          message: error instanceof Error ? error.message : String(error) });
      }
    }
    const selectedIds = new Set(selected.map((skill) => skill.id));
    const metadataById = new Map(discovered.map((skill) => [skill.id, skill.metadata]));
    const completeRoots = resolution.acceptedRoots.filter((root) => {
      const visit = (id, seen = new Set()) => {
        if (seen.has(id)) return true;
        seen.add(id);
        if (!selectedIds.has(id)) return false;
        return (metadataById.get(id)?.dependencies || []).every((dependency) => visit(dependency, seen));
      };
      return visit(root);
    });
    const retained = new Set();
    const retainClosure = (id) => {
      if (retained.has(id)) return;
      retained.add(id);
      for (const dependency of metadataById.get(id)?.dependencies || []) retainClosure(dependency);
    };
    for (const root of completeRoots) retainClosure(root);
    const completeSkills = selected.filter((skill) => retained.has(skill.id));
    return {
      skills: completeSkills,
      chars: completeSkills.reduce((total, skill) => total + skill.instructions.length, 0),
      candidates: candidates.length,
      acceptedRoots: completeRoots,
      rejectedRoots: [...new Set([...resolution.rejectedRoots,
        ...resolution.acceptedRoots.filter((root) => !completeRoots.includes(root))])],
      errors: resolution.errors,
    };
  }

  return Object.freeze({ root: registryRoot, list, search, load, select });
}
