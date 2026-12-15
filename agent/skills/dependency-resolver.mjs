const ID_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;

/** Resolve required skill dependencies into deterministic dependency-first order. */
export function resolveSkillDependencies({ skills = [], roots = [], maxSkills = 50 } = {}) {
  const byId = new Map(skills.map((skill) => [skill.id, skill]));
  const ordered = [];
  const errors = [];
  const state = new Map();
  const invalidNodes = new Set();
  const invalidRoots = new Set();
  const included = new Set();
  let visitedCount = 0;

  function visit(id, chain, root) {
    if (typeof id !== 'string' || !ID_RE.test(id)) {
      errors.push({ code: 'INVALID_DEPENDENCY_ID', skill: chain.at(-1) || root, dependency: id });
      invalidRoots.add(root);
      return false;
    }
    const current = state.get(id);
    if (current === 'done') {
      if (invalidNodes.has(id)) invalidRoots.add(root);
      return !invalidNodes.has(id);
    }
    if (current === 'visiting') {
      errors.push({ code: 'DEPENDENCY_CYCLE', skill: root, cycle: [...chain, id] });
      invalidNodes.add(id);
      invalidRoots.add(root);
      return false;
    }
    const skill = byId.get(id);
    if (!skill) {
      errors.push({ code: 'MISSING_DEPENDENCY', skill: chain.at(-1) || root, dependency: id });
      invalidRoots.add(root);
      return false;
    }
    if (visitedCount >= maxSkills && !included.has(id)) {
      errors.push({ code: 'DEPENDENCY_LIMIT', skill: root, limit: maxSkills });
      invalidRoots.add(root);
      invalidNodes.add(id);
      return false;
    }

    visitedCount += 1;
    state.set(id, 'visiting');
    let valid = true;
    const dependencies = [...(skill.metadata?.dependencies || [])].sort();
    for (const dependency of dependencies) {
      if (!visit(dependency, [...chain, id], root)) valid = false;
    }
    state.set(id, 'done');
    if (valid && !included.has(id)) {
      ordered.push(skill);
      included.add(id);
    } else {
      invalidNodes.add(id);
      invalidRoots.add(root);
    }
    return valid;
  }

  const acceptedRoots = [];
  for (const root of [...new Set(roots)].sort()) {
    if (visit(root, [], root) && !invalidRoots.has(root)) acceptedRoots.push(root);
  }

  const retained = new Set();
  const collect = (id) => {
    if (retained.has(id)) return;
    retained.add(id);
    for (const dependency of byId.get(id)?.metadata?.dependencies || []) collect(dependency);
  };
  for (const root of acceptedRoots) collect(root);

  return {
    skills: ordered.filter((skill) => retained.has(skill.id)),
    acceptedRoots,
    rejectedRoots: [...invalidRoots].sort(),
    errors,
  };
}
