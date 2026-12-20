const CAPABILITY_RE = /^[a-z][a-z0-9]*(?:[.:_-][a-z0-9]+)*$/;
const KNOWN_CAPABILITIES = new Set([
  'workspace.read', 'workspace.write', 'terminal.run', 'package.install',
  'network.request', 'browser.control', 'mcp.invoke',
]);

function asSet(values, label) {
  if (!Array.isArray(values)) throw new TypeError(`${label} must be an array`);
  const result = new Set();
  for (const value of values) {
    if (typeof value === 'string' && value.includes('*')) throw new TypeError('wildcard capabilities are not supported');
    if (typeof value !== 'string' || !CAPABILITY_RE.test(value)) {
      throw new TypeError(`${label} contains an invalid capability identifier`);
    }
    result.add(value);
  }
  return result;
}

/** Evaluate requested capabilities against explicit host grants. */
export function evaluateSkillPermissions(skill, { grants = [], denied = [] } = {}) {
  const requested = asSet(skill?.metadata?.permissions || [], 'skill permissions');
  const granted = asSet(grants, 'grants');
  const blocked = asSet(denied, 'denied permissions');
  const permissions = [...requested].sort().map((capability) => {
    let status = 'denied';
    let reason = 'not explicitly granted';
    if (!KNOWN_CAPABILITIES.has(capability)) reason = 'unknown capability';
    else if (blocked.has(capability)) reason = 'explicitly denied by host';
    else if (granted.has(capability)) { status = 'allowed'; reason = 'explicit host grant'; }
    return Object.freeze({ capability, status, reason });
  });
  return Object.freeze({
    skillId: skill?.id || skill?.metadata?.id || null,
    allowed: Object.freeze(permissions.filter((item) => item.status === 'allowed').map((item) => item.capability)),
    denied: Object.freeze(permissions.filter((item) => item.status === 'denied').map((item) => item.capability)),
    permissions: Object.freeze(permissions),
    executable: false,
  });
}
