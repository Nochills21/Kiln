/*
 * Runs a test directory through `node --test` with an explicit file list.
 *
 * `node --test <dir>` only understands a directory on newest Node: Node 22 on
 * the CI runner treats the argument as a module path and fails with
 * "Cannot find module .../tests". A glob in package.json is no better, because
 * npm scripts do not glob on Windows. Collecting the files here behaves the
 * same on every Node version and every shell.
 *
 *   node scripts/run-tests.mjs tests [more test directories]
 */
import { spawn } from "node:child_process";
import { readdir } from "node:fs/promises";
import path from "node:path";

const roots = process.argv.slice(2);
if (roots.length === 0) {
  console.error("usage: node scripts/run-tests.mjs <test-dir> [<test-dir>...]");
  process.exit(2);
}

async function collect(directory) {
  const found = [];
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) found.push(...(await collect(full)));
    // Same files `node --test` would pick up in a directory; helpers such as
    // tests/test-auth.mjs are imported by tests, not run as their own.
    else if (entry.name.endsWith(".test.mjs")) found.push(full);
  }
  return found;
}

const files = (await Promise.all(roots.map(collect))).flat().sort();
if (files.length === 0) {
  console.error(`no *.test.mjs files under ${roots.join(", ")}`);
  process.exit(1);
}

const child = spawn(process.execPath, ["--test", ...files], { stdio: "inherit" });
child.on("error", (error) => {
  console.error(error.message);
  process.exit(1);
});
child.on("exit", (code, signal) => process.exit(signal ? 1 : (code ?? 1)));
