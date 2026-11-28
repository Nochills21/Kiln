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
 *   node scripts/run-tests.mjs tests --skip browser   # no browser needed
 *   node scripts/run-tests.mjs tests --match browser  # only page tests
 */
import { spawn } from "node:child_process";
import { readdir } from "node:fs/promises";
import path from "node:path";

const args = process.argv.slice(2);
const flag = (name) => {
  const index = args.indexOf(name);
  if (index === -1) return null;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) {
    console.error(`${name} needs a value`);
    process.exit(2);
  }
  args.splice(index, 2);
  return value;
};
const skip = flag("--skip");
const match = flag("--match");
const roots = args;
if (roots.length === 0) {
  console.error("usage: node scripts/run-tests.mjs <test-dir> [--skip text] [--match text]");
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

const all = (await Promise.all(roots.map(collect))).flat().sort();
const normalise = (file) => file.split(path.sep).join("/");
const files = all.filter((file) => {
  const name = normalise(file);
  if (match && !name.includes(match)) return false;
  if (skip && name.includes(skip)) return false;
  return true;
});
if (files.length === 0) {
  console.error(`no test files matched under ${roots.join(", ")}`);
  process.exit(1);
}
console.log(`${files.length} test file(s)`);

// A test that waits on something the runner lacks must fail with its own name
// instead of holding the job open until the job timeout.
const timeout = process.env.KILN_TEST_TIMEOUT_MS || "120000";
const child = spawn(process.execPath, [`--test-timeout=${timeout}`, "--test", ...files], { stdio: "inherit" });
child.on("error", (error) => {
  console.error(error.message);
  process.exit(1);
});
child.on("exit", (code, signal) => process.exit(signal ? 1 : (code ?? 1)));
