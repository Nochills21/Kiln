import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  EscalationCircuitBreaker,
  createEscalationCircuitBreaker,
} from '../src/core/orchestration/circuit-breaker.mjs';

test('same failure signature trips after the repeat threshold', () => {
  const breaker = createEscalationCircuitBreaker({ maxRepeatedFailures: 2 });

  const first = breaker.recordFailure({ signature: 'compile:TS2322', diagnostics: 'a' });
  assert.equal(first.tripped, false);
  assert.equal(breaker.canAttempt(), true);

  const second = breaker.recordFailure({ signature: 'compile:TS2322', diagnostics: 'b' });
  assert.equal(second.tripped, true);
  assert.deepEqual(second.reasons, ['same-failure']);
  assert.equal(second.shouldEscalate, true);
  assert.equal(breaker.open, true);
  assert.equal(breaker.allowAttempt(), false);
});

test('different consecutive failures trip on the consecutive threshold', () => {
  const breaker = new EscalationCircuitBreaker({
    maxRepeatedFailures: 9,
    maxConsecutiveFailures: 3,
  });

  assert.equal(breaker.recordFailure('one').tripped, false);
  assert.equal(breaker.recordFailure('two').tripped, false);
  const third = breaker.recordFailure('three');
  assert.equal(third.tripped, true);
  assert.ok(third.reasons.includes('consecutive-failures'));
});

test('total failures and token budgets are separate trip conditions', () => {
  const total = new EscalationCircuitBreaker({
    maxRepeatedFailures: 20,
    maxConsecutiveFailures: 20,
    maxTotalFailures: 3,
  });
  total.recordFailure('a');
  total.recordFailure('b');
  assert.equal(total.recordFailure('c').tripped, true);
  assert.ok(total.lastDecision.reasons.includes('total-failures'));

  const tokens = new EscalationCircuitBreaker({
    maxRepeatedFailures: 20,
    maxConsecutiveFailures: 20,
    maxTotalFailures: 20,
    maxTokens: 500,
  });
  assert.equal(tokens.recordFailure({ signature: 'a', tokensUsed: 300 }).tripped, false);
  const over = tokens.recordFailure({ signature: 'b', tokensUsed: 250 });
  assert.equal(over.tripped, true);
  assert.ok(over.reasons.includes('token-budget'));
});

test('an open breaker refuses to count more attempts', () => {
  const breaker = createEscalationCircuitBreaker({ maxRepeatedFailures: 1 });
  breaker.recordFailure('same');
  const blocked = breaker.recordFailure('same');
  assert.equal(blocked.tripped, true);
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.counted, false);
  assert.deepEqual(blocked.reasons, ['circuit-open']);
  assert.equal(breaker.totalFailures, 1);
});

test('success closes the circuit and clears the consecutive streak', () => {
  const breaker = createEscalationCircuitBreaker({
    maxRepeatedFailures: 2,
    maxConsecutiveFailures: 2,
  });
  breaker.recordFailure('one');
  breaker.recordFailure('two');
  assert.equal(breaker.open, true);

  breaker.recordSuccess();
  assert.equal(breaker.state, 'closed');
  assert.equal(breaker.canRetry, true);
  assert.equal(breaker.consecutiveFailures, 0);
  assert.equal(breaker.recordFailure('three').tripped, false);
});

test('execute records failures and refuses work once open', async () => {
  const breaker = createEscalationCircuitBreaker({ maxRepeatedFailures: 1 });
  await assert.rejects(
    breaker.execute(async () => {
      throw new Error('build failed');
    }),
    /build failed/,
  );
  assert.equal(breaker.open, true);
  await assert.rejects(
    breaker.execute(async () => 'unreachable'),
    /circuit is open/,
  );
});

test('an escalation packet carries attempt history, diff, files and project rules', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-breaker-'));
  fs.mkdirSync(path.join(root, '.kiln'), { recursive: true });
  fs.writeFileSync(
    path.join(root, '.kiln', 'rules.md'),
    '# Project rules\n- Never use remote fonts.\n- Keep controls at least 44px tall.\n',
  );
  try {
    const breaker = createEscalationCircuitBreaker({
      workspaceRoot: root,
      maxSubtaskIterations: 2,
      maxRepeatedFailures: 9,
      maxConsecutiveFailures: 9,
      maxTotalFailures: 9,
    });
    const base = {
      modelId: 'draft-model',
      modelTier: 'fast',
      source: 'compiler',
      fullDiagnostics: 'TS2322: type mismatch\nTS7006: implicit any',
      turnDiff: 'diff --git a/app.js b/app.js',
      affectedFiles: [{ path: 'app.js', content: 'export const x = 1;\n' }],
      subtaskId: 'subtask-7',
      userObjective: 'Build a pricing page',
    };

    const first = breaker.recordAttempt({
      ...base,
      attemptNumber: 1,
      errorSignature: 'TS2322:first',
      rawSummary: 'first failed patch',
      timestamp: 1_700_000_000_000,
    });
    assert.equal(first.tripped, false);
    assert.equal(first.packet, undefined);

    const second = breaker.recordAttempt({
      ...base,
      attemptNumber: 2,
      errorSignature: 'TS2322:second',
      rawSummary: 'second failed patch',
      timestamp: 1_700_000_000_001,
    });
    assert.equal(second.tripped, true);
    assert.equal(second.triggerReason, 'max_subtask_iterations');
    assert.equal(second.subtaskId, 'subtask-7');
    assert.equal(second.turnDiff, 'diff --git a/app.js b/app.js');
    const packet = second.packet;
    assert.ok(packet);
    assert.equal(packet.subtaskId, 'subtask-7');
    assert.equal(packet.userObjective, 'Build a pricing page');
    assert.equal(packet.triggerReason, 'max_subtask_iterations');
    assert.equal(packet.errorSignature, 'TS2322:second');
    assert.equal(packet.attemptHistory.length, 2);
    assert.deepEqual(packet.attemptHistory[0], {
      attemptNumber: 1,
      modelId: 'draft-model',
      modelTier: 'fast',
      source: 'compiler',
      errorSignature: 'TS2322:first',
      rawSummary: 'first failed patch',
      timestamp: 1_700_000_000_000,
    });
    assert.equal(packet.fullDiagnostics, 'TS2322: type mismatch\nTS7006: implicit any');
    assert.match(packet.turnDiff, /diff --git/);
    assert.deepEqual(packet.affectedFiles, [
      { path: 'app.js', content: 'export const x = 1;\n' },
    ]);
    assert.deepEqual(packet.projectRules, [
      'Never use remote fonts.',
      'Keep controls at least 44px tall.',
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a signature that returns after another failure still counts as repeated', () => {
  const breaker = createEscalationCircuitBreaker({
    maxRepeatedFailures: 2,
    maxConsecutiveFailures: 9,
    maxTotalFailures: 9,
  });
  breaker.recordAttempt({ errorSignature: 'A', modelId: 'draft' });
  breaker.recordAttempt({ errorSignature: 'B', modelId: 'draft' });
  const decision = breaker.recordAttempt({ errorSignature: 'A', modelId: 'draft' });
  assert.equal(decision.tripped, true);
  assert.equal(decision.triggerReason, 'repeated_signature');
});

test('a repeated signature packet uses the repeated_signature trigger', () => {
  const breaker = createEscalationCircuitBreaker({
    maxRepeatedFailures: 2,
    maxConsecutiveFailures: 9,
    maxTotalFailures: 9,
  });
  breaker.recordAttempt({
    modelId: 'draft',
    source: 'runtime',
    errorSignature: 'same-error',
    rawSummary: 'same',
    timestamp: 1,
  });
  const decision = breaker.recordAttempt({
    modelId: 'draft',
    source: 'runtime',
    errorSignature: 'same-error',
    rawSummary: 'same again',
    timestamp: 2,
  });
  assert.equal(decision.packet.triggerReason, 'repeated_signature');
  assert.equal(decision.packet.errorSignature, 'same-error');
});

test('a blank failure gets a stable derived signature', () => {
  const breaker = createEscalationCircuitBreaker({ maxRepeatedFailures: 2 });
  const first = breaker.recordFailure({ diagnostics: [{ code: 'E1' }] });
  const second = breaker.recordFailure({ diagnostics: [{ code: 'E1' }] });
  assert.equal(first.signature, second.signature);
  assert.equal(second.tripped, true);
});
