import { evaluateSkillPermissions } from './policy.mjs';

/** Build a descriptive-only, immutable skill capability context. */
export function createSkillExecutionContext(skill, options = {}) {
  const policy = evaluateSkillPermissions(skill, options);
  return Object.freeze({
    skillId: policy.skillId,
    permissions: policy.permissions,
    allowedCapabilities: policy.allowed,
    deniedCapabilities: policy.denied,
    canExecute: false,
    invoke: undefined,
    note: 'Capability declarations are descriptive only; no skill code or tools are executed.',
  });
}
