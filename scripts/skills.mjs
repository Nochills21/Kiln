/**
 * Skill curriculum helpers for the continuous knowledge loop.
 *
 * The curriculum lives in model/skills.json so it is data, not code: each skill
 * names a goal and a few learner drills. The loop turns one skill per rotation
 * into a teacher topic, so Kiln learns a procedure rather than isolated facts.
 */

import fs from 'node:fs';
import path from 'node:path';

const CURRICULUM = path.join('model', 'skills.json');
const TOPICS = path.join('model', 'topics.json');

function clean(value, limit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

export function readSkillCurriculum(root = process.cwd()) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, CURRICULUM), 'utf8'));
    const skills = Array.isArray(raw?.skills) ? raw.skills : [];
    return skills
      .map((skill) => ({
        id: clean(skill?.id, 64),
        name: clean(skill?.name, 120),
        goal: clean(skill?.goal, 400),
        drills: Array.isArray(skill?.drills)
          ? skill.drills.map((drill) => clean(drill, 240)).filter(Boolean)
          : [],
      }))
      .filter((skill) => skill.id && skill.name && skill.goal && skill.drills.length > 0);
  } catch {
    return [];
  }
}

export function readTopicBank(root = process.cwd()) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, TOPICS), 'utf8'));
    const topics = Array.isArray(raw?.topics) ? raw.topics : [];
    return topics.map((topic) => clean(topic, 240)).filter(Boolean);
  } catch {
    return [];
  }
}

export function skillTopic(skill) {
  const anchors = skill.drills.slice(0, 2).map((drill) => `"${drill}"`).join(' and ');
  return `Skill drill for ${skill.name}: ${skill.goal} Teach the procedure step by step with one worked example, anchored on these learner questions: ${anchors}.`;
}

/**
 * Batch 1 is a skill batch, then one skill batch every `every` batches.
 * Zero or a missing curriculum disables skill batches.
 */
export function isSkillBatch(batch, every, skillCount = 1) {
  if (!skillCount || !Number.isFinite(every) || every < 1) return false;
  return (Math.max(1, Math.trunc(batch)) - 1) % Math.trunc(every) === 0;
}
