import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isRetryStepResult,
  parseRetryStepResult,
  summarizeReflectionLift,
} from '../src/retryTimeline.ts';

test('retry step validator accepts exact Rust runner_retry_step shape with LspDiagnostic array', () => {
  const step = {
    retryAfterMs: 0,
    taskId: 't-104',
    status: 'retry',
    attempt: 1,
    maxAttempts: 3,
    checkpoint: { id: 'cp-1', label: 'retry-t-104-a1', commit: 'abc123', createdAt: 1000 },
    verifyReport: { ok: false, cwd: '/repo', checks: [] },
    reflectionsUsed: 2,
    reason: 'verification failed; prepared retry packet',
    handoffPacket: {
      attempt: 1,
      maxAttempts: 3,
      recommendedModel: 'frontier-1',
      reflectionLessons: ['[rust] Import helper before use'],
      diagnostics: [
        { file: 'src/lib.rs', line: 12, column: 5, severity: 'error', message: 'error[E0425]', source: 'rustc' },
      ],
      summary: 'Retry attempt 1/3',
    },
  };
  assert.equal(isRetryStepResult(step), true);
  assert.deepEqual(parseRetryStepResult(step), step);
  // String diagnostics must be rejected so contract drift never slips silently.
  assert.equal(isRetryStepResult({ ...step, handoffPacket: { ...step.handoffPacket, diagnostics: 'plain string' } }), false);
});

test('summarizeReflectionLift computes exact pass-rate delta', () => {
  const cases = Array.from({ length: 10 }, (_, i) => ({
    baselinePassed: i < 4,
    reflectedPassed: i < 8,
  }));
  assert.deepEqual(summarizeReflectionLift(cases), {
    total: 10,
    baselinePct: 40,
    reflectedPct: 80,
    liftPct: 40,
  });
});

test('retry step accepts backoff only with a valid delay', () => {
  const step = {
    taskId: 't', status: 'backoff', attempt: 1, maxAttempts: 3, retryAfterMs: 750,
    checkpoint: null, verifyReport: null, reflectionsUsed: 0, reason: 'wait',
    handoffPacket: { attempt: 1, maxAttempts: 3, recommendedModel: null, reflectionLessons: [], diagnostics: [], summary: 'wait' },
  };
  assert.equal(isRetryStepResult(step), true);
  assert.equal(isRetryStepResult({ ...step, retryAfterMs: -1 }), false);
  assert.equal(isRetryStepResult({ ...step, retryAfterMs: undefined }), false);
});
