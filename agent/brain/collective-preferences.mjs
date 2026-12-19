import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const FILE_NAME = path.join('.kiln', 'collective-preferences.json');
const DEFAULT_ENABLED = true;

function preferencePath(root) {
  return path.join(path.resolve(root), FILE_NAME);
}

function safeDirectory(filePath, create) {
  const directory = path.dirname(filePath);
  if (create && !fs.existsSync(directory)) fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('collective preferences directory must be a real directory');
  return directory;
}

/**
 * Missing preference means enabled for new installations. Any unreadable,
 * malformed or unsafe existing preference fails closed (disabled).
 */
export function readCollectivePreference(root = '.') {
  const filePath = preferencePath(root);
  try {
    safeDirectory(filePath, false);
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) {
      return { enabled: false, source: 'invalid', reason: 'unsafe preference file' };
    }
    const value = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (value?.schemaVersion !== 1 || typeof value.enabled !== 'boolean') {
      return { enabled: false, source: 'invalid', reason: 'invalid preference schema' };
    }
    return { enabled: value.enabled, source: 'saved' };
  } catch (error) {
    if (error?.code === 'ENOENT') return { enabled: DEFAULT_ENABLED, source: 'default' };
    return { enabled: false, source: 'invalid', reason: 'preference could not be read safely' };
  }
}

/** Persist the user's explicit opt-in/opt-out choice using a private atomic write. */
export function setCollectivePreference(root = '.', enabled) {
  if (typeof enabled !== 'boolean') throw new TypeError('enabled must be a boolean');
  const filePath = preferencePath(root);
  const directory = safeDirectory(filePath, true);
  if (fs.existsSync(filePath)) {
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('refusing to replace an unsafe preference file');
  }
  const temporary = path.join(directory, `.collective-preferences-${crypto.randomBytes(8).toString('hex')}.tmp`);
  let descriptor;
  try {
    descriptor = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(descriptor, `${JSON.stringify({ schemaVersion: 1, enabled, updatedAt: new Date().toISOString() }, null, 2)}\n`);
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.renameSync(temporary, filePath);
    try { fs.chmodSync(filePath, 0o600); } catch { /* permissions may be unsupported */ }
    return readCollectivePreference(root);
  } catch (error) {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    try { fs.unlinkSync(temporary); } catch { /* best effort cleanup */ }
    throw error;
  }
}

export function isCollectiveLearningEnabled(root = '.') {
  return readCollectivePreference(root).enabled;
}
