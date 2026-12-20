import fs from 'node:fs';
import path from 'node:path';

const CAPABILITY_RE = /^[a-z][a-z0-9]*(?:[.:_-][a-z0-9]+)*$/;
const SKILL_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DEFAULT_MAX_AUDIT_ENTRIES = 5_000;

function validateIdentity(skillId, capability) {
  if (typeof skillId !== 'string' || !SKILL_ID_RE.test(skillId)) {
    throw new TypeError('skillId must be a lowercase skill slug');
  }
  if (typeof capability !== 'string' || !CAPABILITY_RE.test(capability) || capability.includes('*')) {
    throw new TypeError('capability must be an exact identifier');
  }
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function emptyState() {
  return { version: 1, grants: {}, audit: [] };
}

function grantsFor(grants, skillId) {
  return Object.hasOwn(grants, skillId) ? grants[skillId] : [];
}

/**
 * Small, local persistent security ledger for SkillForge.
 *
 * The store is host-owned. Skill code must never receive this object. Writes
 * are serialized and persisted through same-directory temp-file replacement.
 * This is an application-level ledger, not tamper-proof storage.
 */
export function createSkillSecurityStore({
  root = '.',
  file = '.kiln/security/state.json',
  maxAuditEntries = DEFAULT_MAX_AUDIT_ENTRIES,
} = {}) {
  if (typeof root !== 'string' || !root.trim()) throw new TypeError('root is required');
  if (typeof file !== 'string' || !file || path.isAbsolute(file)
    || file.split(/[\\/]/).some((part) => part === '..' || part === '')) {
    throw new TypeError('file must be a safe relative path');
  }
  if (!Number.isInteger(maxAuditEntries) || maxAuditEntries < 1 || maxAuditEntries > 50_000) {
    throw new TypeError('maxAuditEntries must be between 1 and 50000');
  }

  const requestedRoot = path.resolve(root);
  const rootStat = fs.lstatSync(requestedRoot);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error('security store root must be a real directory, not a symlink');
  }
  const base = fs.realpathSync(requestedRoot);
  const filename = path.resolve(base, file);
  if (filename !== base && !filename.startsWith(base + path.sep)) {
    throw new Error('security store path escapes its root');
  }
  const directory = path.dirname(filename);
  const relativeDirectory = path.relative(base, directory);
  let cursor = base;
  for (const part of relativeDirectory.split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, part);
    if (!fs.existsSync(cursor)) fs.mkdirSync(cursor, { mode: 0o700 });
    const stat = fs.lstatSync(cursor);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error('security store directory chain must contain only real directories');
    }
  }
  if (fs.existsSync(filename)) {
    const stat = fs.lstatSync(filename);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error('security store file must be a regular file, not a symlink');
    }
    if (stat.size > 20_000_000) throw new Error('security store file exceeds the 20 MB safety limit');
    fs.chmodSync(filename, 0o600);
  }

  let state = emptyState();
  if (fs.existsSync(filename)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filename, 'utf8'));
      if (!parsed || parsed.version !== 1 || !parsed.grants || typeof parsed.grants !== 'object'
        || Array.isArray(parsed.grants) || !Array.isArray(parsed.audit)
        || parsed.audit.some((event) => !event || typeof event !== 'object' || Array.isArray(event)
          || typeof event.stage !== 'string' || !Number.isFinite(event.at))) {
        throw new Error('invalid security store structure');
      }
      for (const [skillId, capabilities] of Object.entries(parsed.grants)) {
        if (!SKILL_ID_RE.test(skillId) || !Array.isArray(capabilities)
          || capabilities.some((capability) => typeof capability !== 'string'
            || !CAPABILITY_RE.test(capability) || capability.includes('*'))) {
          throw new Error('invalid persisted skill permission grant');
        }
      }
      state = {
        version: 1,
        grants: Object.fromEntries(Object.entries(parsed.grants)
          .map(([id, capabilities]) => [id, [...new Set(capabilities)].sort()])),
        audit: parsed.audit.slice(-maxAuditEntries),
      };
    } catch (error) {
      throw new Error(`cannot load SkillForge security store: ${error.message}`);
    }
  }

  let writeQueue = Promise.resolve();
  let sequence = 0;
  let mutationQueue = Promise.resolve();
  const transact = (operation) => {
    const result = mutationQueue.then(operation, operation);
    mutationQueue = result.then(() => undefined, () => undefined);
    return result;
  };
  const persist = (nextState = state) => {
    const snapshot = JSON.stringify(nextState, null, 2) + '\n';
    const temporary = `${filename}.${process.pid}.${++sequence}.tmp`;
    const write = async () => {
      let handle;
      try {
        handle = await fs.promises.open(temporary, 'wx', 0o600);
        await handle.writeFile(snapshot, 'utf8');
        await handle.sync();
        await handle.close();
        handle = null;
        await fs.promises.rename(temporary, filename);
        let dir;
        try {
          dir = await fs.promises.open(directory, 'r');
          await dir.sync();
        } catch {
          // Directory fsync is not available on every supported platform.
        } finally {
          await dir?.close().catch(() => {});
        }
      } catch (error) {
        await handle?.close().catch(() => {});
        await fs.promises.unlink(temporary).catch(() => {});
        throw error;
      }
    };
    writeQueue = writeQueue.then(write, write);
    return writeQueue;
  };

  const normalizeAudit = (event) => {
    if (!event || typeof event !== 'object' || Array.isArray(event)) {
      throw new TypeError('audit event must be an object');
    }
    return {
      at: Number.isFinite(event.at) ? event.at : Date.now(),
      skillId: typeof event.skillId === 'string' ? event.skillId.slice(0, 128) : null,
      capability: typeof event.capability === 'string' ? event.capability.slice(0, 128) : null,
      stage: typeof event.stage === 'string' ? event.stage.slice(0, 48) : 'event',
      ...(typeof event.actor === 'string' ? { actor: event.actor.slice(0, 128) } : {}),
      ...(typeof event.reason === 'string' ? { reason: event.reason.slice(0, 500) } : {}),
      ...(typeof event.durationMs === 'number' && Number.isFinite(event.durationMs)
        ? { durationMs: Math.max(0, event.durationMs) } : {}),
      ...(typeof event.requestId === 'string' ? { requestId: event.requestId.slice(0, 128) } : {}),
    };
  };
  const appendAudit = (target, event) => {
    target.audit.push(normalizeAudit(event));
    if (target.audit.length > maxAuditEntries) target.audit.splice(0, target.audit.length - maxAuditEntries);
  };

  const recordAudit = (event) => transact(async () => {
    const next = clone(state);
    appendAudit(next, event);
    await persist(next);
    state = next;
    return Object.freeze({ ...state.audit[state.audit.length - 1] });
  });

  const grant = (skillId, capability, { actor = 'host' } = {}) => transact(async () => {
    validateIdentity(skillId, capability);
    const next = clone(state);
    const current = new Set(grantsFor(next.grants, skillId));
    const changed = !current.has(capability);
    if (changed) {
      current.add(capability);
      next.grants[skillId] = [...current].sort();
      appendAudit(next, { skillId, capability, stage: 'permission.granted', actor });
      await persist(next);
      state = next;
    }
    return Object.freeze({ skillId, capability, granted: true, changed });
  });

  const revoke = (skillId, capability, { actor = 'host', reason = 'revoked by host' } = {}) => transact(async () => {
    validateIdentity(skillId, capability);
    const next = clone(state);
    const current = new Set(grantsFor(next.grants, skillId));
    const changed = current.delete(capability);
    if (changed) {
      if (current.size) next.grants[skillId] = [...current].sort();
      else delete next.grants[skillId];
      appendAudit(next, { skillId, capability, stage: 'permission.revoked', actor, reason });
      await persist(next);
      state = next;
    }
    return Object.freeze({ skillId, capability, granted: false, changed });
  });

  const hasGrant = (skillId, capability) => {
    validateIdentity(skillId, capability);
    return grantsFor(state.grants, skillId).includes(capability);
  };

  const listPermissions = (skillId) => {
    if (skillId !== undefined && (typeof skillId !== 'string' || !SKILL_ID_RE.test(skillId))) {
      throw new TypeError('skillId must be a lowercase skill slug');
    }
    const entries = skillId
      ? { [skillId]: grantsFor(state.grants, skillId) }
      : state.grants;
    return Object.freeze(Object.entries(entries).sort(([a], [b]) => a.localeCompare(b))
      .map(([id, capabilities]) => Object.freeze({ skillId: id, capabilities: Object.freeze([...capabilities]) })));
  };

  const listAudit = ({ skillId, capability, stage, limit = 100, before } = {}) => {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1_000) throw new TypeError('limit must be between 1 and 1000');
    return Object.freeze(state.audit.filter((event) =>
      (!skillId || event.skillId === skillId)
      && (!capability || event.capability === capability)
      && (!stage || event.stage === stage)
      && (!Number.isFinite(before) || event.at < before))
      .slice(-limit).reverse().map((event) => Object.freeze({ ...event })));
  };

  return Object.freeze({
    grant,
    revoke,
    hasGrant,
    listPermissions,
    recordAudit,
    listAudit,
    get filePath() { return filename; },
  });
}
