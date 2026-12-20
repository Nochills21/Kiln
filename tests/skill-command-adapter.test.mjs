import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createCommandCapabilityHandlers } from '../agent/skills/adapters/commands.mjs';

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'kiln-command-adapter-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

const nodeCommand = (validateArgs) => ({
  executable: process.execPath,
  ...(validateArgs ? { validateArgs } : {}),
});

test('command adapter runs only an explicitly registered executable without a shell', async (t) => {
  const root = await fixture(t);
  const handlers = createCommandCapabilityHandlers({
    root,
    commands: {
      'node-version': nodeCommand((args) => {
        assert.deepEqual(args, ['--version']);
        return args;
      }),
    },
  });
  const result = await handlers['terminal.run']({ input: { command: 'node-version', args: ['--version'] } });
  assert.match(result.stdout, /^v\d+/);
  assert.equal(result.exitCode, 0);
  assert.equal(result.command, 'node-version');
});

test('unknown commands and unvalidated arguments are rejected', async (t) => {
  const root = await fixture(t);
  const handlers = createCommandCapabilityHandlers({
    root,
    commands: { fixed: nodeCommand() },
  });
  await assert.rejects(handlers['terminal.run']({ input: { command: 'not-registered' } }), /registered command/);
  await assert.rejects(handlers['terminal.run']({ input: { command: 'fixed', args: ['--version'] } }), /accepts no arguments/);
  await assert.rejects(handlers['terminal.run']({ input: { command: 'fixed', args: ['bad\0arg'] } }), /without NUL/);
});

test('argument validator is the only route for dynamic arguments', async (t) => {
  const root = await fixture(t);
  const handlers = createCommandCapabilityHandlers({
    root,
    commands: {
      echo: nodeCommand((args) => {
        if (args.length !== 2 || args[0] !== '-e' || args[1] !== 'process.stdout.write("approved")') {
          throw new Error('arguments rejected by host policy');
        }
        return args;
      }),
    },
  });
  const result = await handlers['terminal.run']({
    input: { command: 'echo', args: ['-e', 'process.stdout.write("approved")'] },
  });
  assert.equal(result.stdout, 'approved');
  await assert.rejects(handlers['terminal.run']({
    input: { command: 'echo', args: ['-e', 'process.exit(99)'] },
  }), /arguments rejected/);
});

test('command output is capped and excessive output terminates the process', async (t) => {
  const root = await fixture(t);
  const handlers = createCommandCapabilityHandlers({
    root,
    maxOutputBytes: 32,
    commands: {
      noisy: nodeCommand((args) => {
        assert.deepEqual(args, ['-e', 'process.stdout.write("x".repeat(10000))']);
        return args;
      }),
    },
  });
  await assert.rejects(handlers['terminal.run']({
    input: { command: 'noisy', args: ['-e', 'process.stdout.write("x".repeat(10000))'] },
  }), /output limit/);
});

test('command timeout and abort signal stop execution', async (t) => {
  const root = await fixture(t);
  const handlers = createCommandCapabilityHandlers({
    root,
    maxRunMs: 30,
    killGraceMs: 10,
    commands: {
      slow: nodeCommand((args) => {
        assert.deepEqual(args, ['-e', 'setInterval(() => {}, 1000)']);
        return args;
      }),
    },
  });
  await assert.rejects(handlers['terminal.run']({
    input: { command: 'slow', args: ['-e', 'setInterval(() => {}, 1000)'] },
  }), /timed out/);

  const controller = new AbortController();
  const pending = handlers['terminal.run']({
    input: { command: 'slow', args: ['-e', 'setInterval(() => {}, 1000)'], signal: controller.signal },
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(new Error('test cancelled')), 20);
  await assert.rejects(pending, /test cancelled/);
});

test('command registration rejects relative executables and malformed environment allowlists', () => {
  assert.throws(() => createCommandCapabilityHandlers({
    commands: { bad: { executable: 'node' } },
  }), /absolute executable/);
  assert.throws(() => createCommandCapabilityHandlers({
    commands: { bad: { executable: process.execPath, envAllowlist: ['PATH;HOME'] } },
  }), /environment variable names/);
});

test('command environment is empty unless host allowlists inherited names', async (t) => {
  const root = await fixture(t);
  const previousSecret = process.env.KILN_TEST_SECRET;
  const previousAllowed = process.env.KILN_TEST_ALLOWED;
  process.env.KILN_TEST_SECRET = 'must-not-leak';
  process.env.KILN_TEST_ALLOWED = 'allowed-value';
  t.after(() => {
    if (previousSecret === undefined) delete process.env.KILN_TEST_SECRET;
    else process.env.KILN_TEST_SECRET = previousSecret;
    if (previousAllowed === undefined) delete process.env.KILN_TEST_ALLOWED;
    else process.env.KILN_TEST_ALLOWED = previousAllowed;
  });
  const childScript = 'process.stdout.write(JSON.stringify(process.env))';
  const handlers = createCommandCapabilityHandlers({
    root,
    commands: {
      inspect: nodeCommand((args) => {
        assert.deepEqual(args, ['-e', childScript]);
        return args;
      }),
      allowlisted: {
        executable: process.execPath,
        envAllowlist: ['KILN_TEST_ALLOWED'],
        validateArgs: (args) => {
          assert.deepEqual(args, ['-e', childScript]);
          return args;
        },
      },
    },
  });
  const result = await handlers['terminal.run']({
    input: { command: 'inspect', args: ['-e', childScript] },
  });
  const childEnv = JSON.parse(result.stdout || '{}');
  assert.equal(Object.hasOwn(childEnv, 'KILN_TEST_SECRET'), false, 'unlisted host variable leaked into the child');
  if (process.platform === 'win32') {
    // Windows always supplies a small set of system variables to a new process.
    const windowsSystemVars = /^(HOMEDRIVE|HOMEPATH|LOGONSERVER|PATH|SYSTEMDRIVE|SYSTEMROOT|TEMP|TMP|USERDOMAIN|USERNAME|USERPROFILE|WINDIR)$/;
    const unexpected = Object.keys(childEnv).filter((key) => !windowsSystemVars.test(key));
    assert.deepEqual(unexpected, [], 'only Windows system variables may appear without an allowlist');
  } else {
    assert.deepEqual(Object.keys(childEnv), []);
  }
  const allowed = await handlers['terminal.run']({
    input: { command: 'allowlisted', args: ['-e', childScript] },
  });
  const allowedEnv = JSON.parse(allowed.stdout);
  assert.equal(allowedEnv.KILN_TEST_ALLOWED, 'allowed-value');
  assert.equal(Object.hasOwn(allowedEnv, 'KILN_TEST_SECRET'), false, 'unlisted host variable leaked into the allowlisted child');
});
