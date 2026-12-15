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

function safeAudit(callback, event) {
  if (typeof callback !== 'function') return Promise.resolve();
  return Promise.resolve(callback(Object.freeze({ ...event })));
}

/**
 * Host-owned capability broker.
 *
 * Handlers are registered by trusted host code. A skill can only receive a
 * scoped facade for capabilities already granted by the host policy, and
 * every call must also pass the host's per-invocation authorization callback.
 * This is an application-level gate, not an OS process/container sandbox.
 */
export function createSkillCapabilityBroker({
  handlers = {},
  authorize = async () => false,
  onAudit = () => {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxInputChars = DEFAULT_MAX_PAYLOAD_CHARS,
  maxOutputChars = DEFAULT_MAX_PAYLOAD_CHARS,
} = {}) {
  if (!handlers || typeof handlers !== 'object' || Array.isArray(handlers)) {
    throw new TypeError('handlers must be an object keyed by exact capability');
  }
  if (typeof authorize !== 'function') throw new TypeError('authorize must be a function');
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

  function forSkill({ skillId, permissions } = {}) {
    if (typeof skillId !== 'string' || !skillId.trim()) throw new TypeError('skillId is required');
    const granted = new Set(permissions?.allowedCapabilities || []);
    return Object.freeze({
      skillId,
      invoke: async (capability, input = {}) => {
        const startedAt = Date.now();
        const base = { skillId, capability: String(capability || '') };
        await safeAudit(onAudit, { ...base, stage: 'requested', at: startedAt });
        if (!granted.has(capability)) {
          await safeAudit(onAudit, { ...base, stage: 'denied', reason: 'capability not granted' });
          throw new Error(`skill ${skillId} is not granted ${capability}`);
        }
        const handler = registered.get(capability);
        if (!handler) {
          await safeAudit(onAudit, { ...base, stage: 'denied', reason: 'no host handler registered' });
          throw new Error(`no host handler registered for ${capability}`);
        }
        const safeInput = cloneJson(input, 'capability input', maxInputChars);
        const approved = await authorize({ ...base, input: safeInput });
        if (approved !== true) {
          await safeAudit(onAudit, { ...base, stage: 'denied', reason: 'invocation not approved' });
          throw new Error(`invocation of ${capability} was not approved`);
        }

        const controller = new AbortController();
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
              timer = setTimeout(() => {
                controller.abort(new Error('capability invocation timed out'));
                reject(new Error(`capability ${capability} timed out after ${timeoutMs}ms`));
              }, timeoutMs);
            }),
          ]);
          const safeOutput = cloneJson(result, 'capability output', maxOutputChars);
          await safeAudit(onAudit, {
            ...base,
            stage: 'completed',
            durationMs: Date.now() - startedAt,
          });
          return safeOutput;
        } catch (error) {
          await safeAudit(onAudit, {
            ...base,
            stage: 'failed',
            durationMs: Date.now() - startedAt,
            reason: error instanceof Error ? error.message : String(error),
          });
          throw error;
        } finally {
          if (timer) clearTimeout(timer);
        }
      },
    });
  }

  return Object.freeze({ forSkill, capabilities: Object.freeze([...registered.keys()].sort()) });
}
