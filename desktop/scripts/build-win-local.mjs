// Build the Windows installer on a machine that cannot unpack electron-builder's
// signing-tools archive.
//
// That archive contains macOS symlinks, and Windows refuses to create symlinks
// without Developer Mode or elevation, so electron-builder gives up while
// stamping the executable. The same work is done here in three steps that do not
// need that archive: package the app unpacked, stamp icon and version with the
// rcedit already on disk, then wrap the prepared directory in the NSIS
// installer. On CI (and any Windows machine with Developer Mode) the plain
// `npm run dist:win` is still the shorter path.

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const project = path.dirname(here);
const electronBuilder = ['electron-builder', '--publish', 'never', '-c.win.signAndEditExecutable=false'];

// `npx.cmd` only runs through a shell, but a shell re-splits arguments on
// spaces, so native binaries are invoked directly.
function run(command, args, { shell = false } = {}) {
  execFileSync(command, args, { cwd: project, stdio: 'inherit', shell });
}

const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';

function findRcedit() {
  const cache = path.join(
    process.env.LOCALAPPDATA || path.join(homedir(), '.cache'),
    'electron-builder',
    'Cache',
    'winCodeSign',
  );
  if (!existsSync(cache)) return null;
  for (const entry of readdirSync(cache)) {
    const candidate = path.join(cache, entry, 'rcedit-x64.exe');
    if (existsSync(candidate) && statSync(candidate).size > 0) return candidate;
  }
  return null;
}

const pkg = JSON.parse(execFileSync(process.execPath, ['-p', 'JSON.stringify(require("./package.json"))'], {
  cwd: project,
  encoding: 'utf8',
}));

console.log('› packaging unpacked');
run(npx, [...electronBuilder, '--dir'], { shell: process.platform === 'win32' });

const exe = path.join(project, 'dist', 'win-unpacked', 'Kiln.exe');
const ico = path.join(project, 'build', 'icon.ico');
if (!existsSync(ico)) {
  run(process.execPath, [path.join(here, 'png-to-ico.mjs'), path.join(project, '..', 'public', 'icons', 'icon-192.png'), ico]);
}

const rcedit = findRcedit();
if (rcedit) {
  console.log('› stamping icon and version');
  run(rcedit, [
    exe,
    '--set-icon', ico,
    '--set-file-version', `${pkg.version}.0`,
    '--set-product-version', `${pkg.version}.0`,
    '--set-version-string', 'ProductName', pkg.productName,
    '--set-version-string', 'FileDescription', pkg.description,
    '--set-version-string', 'CompanyName', pkg.author,
    '--set-version-string', 'LegalCopyright', 'Copyright © 2026 Zaid Saadeh',
    '--set-version-string', 'OriginalFilename', 'Kiln.exe',
  ]);
} else {
  console.warn('! rcedit not found in the electron-builder cache; the executable keeps the default icon');
}

console.log('› building the installer');
run(npx, [
  ...electronBuilder,
  '--win', 'nsis',
  '--prepackaged', path.join(project, 'dist', 'win-unpacked'),
], { shell: process.platform === 'win32' });

console.log(`done: dist/Kiln-${pkg.version}-setup.exe`);
