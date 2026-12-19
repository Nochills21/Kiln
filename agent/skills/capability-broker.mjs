import { randomUUID } from 'node:crypto';

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_PAYLOAD_CHARS = 32_000;

function cloneJson(value, label, maxChars) {
  let encoded;
  try { encoded = JSON.stringify(value ?? {}); }
  catch { throw new TypeError(`${label} must be JSON-serializable`); }
  if (typeof encoded !== 'string' || encoded.length > maxChars) {
    throw new RangeError(`${label} exceeds the ${maxChars}-character limit`);
  }
  let clone;
  try { clone = JSON.parse(encoded); }
  catch { throw new TypeError(`${label} must be valid JSON data`); }
  if (!clone || typeof clone !== 'object' || Array.isArray(clone)) {
    throw new TypeError(`${label} must be a JSON object`);
  }
  return clone;
}

async function writeAudit(onAudit, securityStore, event) {
  const immutable = Object.freeze({ ...event });
  if (securityStore) await securityStore.recordAudit(immutable);
  if (typeof onAudit === 'function') await onAudit(immutable);
}

/**
 * Host-owned capability broker.
 *
 * When a securityStore is supplied, its persistent per-skill grants become
 * authoritative. The broker's revoke() also aborts matching in-flight calls.
 * Without a store, the original immutable permission snapshot behavior remains.
 */
export function createSkillCapabilityBroker({
  handlers = {},
  authorize = async () => false,
  onAudit = () => {},
  securityStore = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxInputChars = DEFAULT_MAX_PAYLOAD_CHARS,
  maxOutputChars = DEFAULT_MAX_PAYLOAD_CHARS,
} = {}) {
  if (!handlers || typeof handlers !== 'object' || Array.isArray(handlers)) {
    throw new TypeError('handlers must be an object keyed by exact capability');
  }
  if (typeof authorize !== 'function') throw new TypeError('authorize must be a function');
  if (securityStore && (typeof securityStore.hasGrant !== 'function'
    || typeof securityStore.grant !== 'function' || typeof securityStore.revoke !== 'function'
    || typeof securityStore.recordAudit !== 'function' || typeof securityStore.listAudit !== 'function'
    || typeof securityStore.listPermissions !== 'function')) {
    throw new TypeError('securityStore does not implement the SkillForge security-store contract');
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1) throw new TypeError('timeoutMs must be positive');
  if (!Number.isInteger(maxInputChars) || maxInputChars < 1) throw new TypeError('maxInputChars must be positive');
  if (!Number.isInteger(maxOutputChars) || maxOutputChars < 1) throw new TypeError('maxOutputChars must be positive');

  const registered = new Map();
  for (const [capability, handler] of Object.entries(handlers)) {
    if (!/^[a-z][a-z0-9]*(?:[.:_-][a-z0-9]+)*$/.test(capability) || capability.includes('*')) {
      throw new TypeError(`invalid handler capability: ${capability}`);
    }
    if (typeof handler !== 'function') throw new TypeError(`handler for ${capability} must be a function`);
    registered.set(capability, handler);
  }

  const active = new Map();
  const activeKey = (skillId, capability) => `${skillId}\\0${capability}`;

  async function grant(skillId, capability, options) {
    if (!securityStore) throw new Error('persistent permission management requires a securityStore');
    return securityStore.grant(skillId, capability, options);
  }

  async function revoke(skillId, capability, options) {
    if (!securityStore) throw new Error('persistent permission management requires a securityStore');
    const result = await securityStore.revoke(skillId, capability, options);
    if (result.changed) {
      const controllers = active.get(activeKey(skillId, capability));
      for (const controller of controllers || []) controller.abort(new Error('capability permission revoked'));
    }
    return result;
  }

  function forSkill({ skillId, permissions } = {}) {
    if (typeof skillId !== 'string' || !skillId.trim()) throw new TypeError('skillId is required');
    const granted = new Set(permissions?.allowedCapabilities || []);
    const policyDenied = new Set((permissions?.permissions || [])
      .filter((entry) => entry?.reason === 'explicitly denied by host' || entry?.reason === 'unknown capability')
      .map((entry) => entry.capability));
    const requested = new Set([
      ...(permissions?.permissions || []).map((entry) => entry?.capability).filter(Boolean),
      ...granted,
    ]);
    return Object.freeze({
      skillId,
      invoke: async (capability, input = {}) => {
        const startedAt = Date.now();
        const requestId = randomUUID();
        const base = { skillId, capability: String(capability || ''), requestId };
        await writeAudit(onAudit, securityStore, { ...base, stage: 'requested', at: startedAt });

        const permitted = securityStore
          ? requested.has(capability) && !policyDenied.has(capability) && securityStore.hasGrant(skillId, capability)
          : granted.has(capability);
        if (!permitted) {
          await writeAudit(onAudit, securityStore, { ...base, stage: 'denied', reason: 'capability not granted' });
          throw new Error(`skill ${skillId} is not granted ${capability}`);
        }
        const handler = registered.get(capability);
        if (!handler) {
          await writeAudit(onAudit, securityStore, { ...base, stage: 'denied', reason: 'no host handler registered' });
          throw new Error(`no host handler registered for ${capability}`);
        }
        const safeInput = cloneJson(input, 'capability input', maxInputChars);
        const decision = await authorize({ ...base, input: safeInput });
        const approved = decision === true || decision?.approved === true;
        if (!approved) {
          await writeAudit(onAudit, securityStore, { ...base, stage: 'denied', reason: 'invocation not approved' });
          throw new Error(`invocation of ${capability} was not approved`);
        }
        // Re-check after asynchronous approval so a concurrent revocation wins.
        if (securityStore && !securityStore.hasGrant(skillId, capability)) {
          await writeAudit(onAudit, securityStore, { ...base, stage: 'denied', reason: 'permission revoked during approval' });
          throw new Error(`permission for ${capability} was revoked`);
        }

        const controller = new AbortController();
        const key = activeKey(skillId, capability);
        if (!active.has(key)) active.set(key, new Set());
        active.get(key).add(controller);
        let timer;
        try {
          const result = await Promise.race([
            Promise.resolve().then(() => handler({
              skillId,
              capability,
              input: safeInput,
              signal: controller.signal,
            })),
            new Promise((_, reject) => {
              controller.signal.addEventListener('abort', () => {
                const reason = controller.signal.reason;
                reject(reason instanceof Error ? reason : new Error('capability invocation aborted'));
              }, { once: true });
            }),
            new Promise((_, reject) => {
              timer = setTimeout(() => {
                const error = new Error(`capability ${capability} timed out after ${timeoutMs}ms`);
                controller.abort(error);
                reject(error);
              }, timeoutMs);
            }),
          ]);
          const safeOutput = cloneJson(result, 'capability output', maxOutputChars);
          await writeAudit(onAudit, securityStore, {
            ...base,
            stage: 'completed',
            ...(typeof decision?.actor === 'string' ? { actor: decision.actor } : {}),
            durationMs: Date.now() - startedAt,
          });
          return safeOutput;
        } catch (error) {
          await writeAudit(onAudit, securityStore, {
            ...base,
            stage: 'failed',
            durationMs: Date.now() - startedAt,
            reason: error instanceof Error ? error.message : String(error),
          });
          throw error;
        } finally {
          if (timer) clearTimeout(timer);
          active.get(key)?.delete(controller);
          if (active.get(key)?.size === 0) active.delete(key);
        }
      },
    });
  }

  return Object.freeze({
    forSkill,
    grant,
    revoke,
    listPermissions: (...args) => securityStore?.listPermissions?.(...args) || Object.freeze([]),
    getGrantedCapabilities: (skillId) => securityStore
      ? Object.freeze([...(securityStore.listPermissions(skillId)[0]?.capabilities || [])])
      : null,
    listAudit: (...args) => securityStore?.listAudit?.(...args) || Object.freeze([]),
    capabilities: Object.freeze([...registered.keys()].sort()),
  });
}
