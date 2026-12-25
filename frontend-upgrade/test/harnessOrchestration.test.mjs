import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HARNESS_MAX_GOAL_CHARS,
  parseFileList,
  parseHandoffPacket,
  parseHandoffs,
  parseLeaseConflicts,
  parseLeases,
  parsePatternList,
  parseRiskList,
  parseRunnerFinishResult,
  parseRunnerRetryPlan,
  parseRunnerStartResult,
  validateHarnessId,
  validateHarnessRepoPath,
  validateHarnessText,
  validateRetryNumbers,
} from '../src/harnessOrchestration.ts';

const checkpoint = { id: 'cp-1', commit: 'abc', label: 'pre-task', createdAt: 1700000000000 };
const worktree = { taskId: 'task-1', path: '/repo/.ox-worktrees/task-1', branch: 'kova/task-1' };
const report = { ok: true, cwd: '/repo', checks: [{ name: 'tests', ok: true, summary: 'ok' }] };
const handoff = {
  taskId: 'task-1', fromAgent: 'agent-1', toAgent: 'agent-2', goal: 'Finish UI',
  filesChanged: ['src/a.ts'], verifyStatus: 'passed', openRisks: ['needs review'],
  nextStep: 'Open PR', createdAt: 1700000000000,
};

test('harness IDs, repo paths and lists validate like the backend', () => {
  assert.equal(validateHarnessId(' task_1 ', 'Task ID'), 'task_1');
  assert.throws(() => validateHarnessId('bad id', 'Task ID'), /Task ID/);
  assert.throws(() => validateHarnessId('x'.repeat(65), 'Task ID'), /Task ID/);
  assert.equal(validateHarnessRepoPath(' /repo '), '/repo');
  assert.throws(() => validateHarnessRepoPath('   '), /trusted repository/);
  assert.throws(() => validateHarnessRepoPath('/repo\0'), /invalid/);
  assert.deepEqual(parsePatternList(' ./src/ui/**/ , README.md\nsrc/ui/** '), ['src/ui/**', 'README.md']);
  assert.throws(() => parsePatternList(' , \n '), /at least one/);
  assert.throws(() => parsePatternList(Array.from({ length: 33 }, (_, index) => `src/${index}`).join(',')), /32 file patterns/);
  assert.deepEqual(parseFileList('src/a.ts, src/b.ts\nsrc/a.ts'), ['src/a.ts', 'src/b.ts']);
  assert.deepEqual(parseFileList(''), []);
  assert.throws(() => parseFileList(Array.from({ length: 51 }, (_, index) => `src/${index}.ts`).join('\n')), /50 files/);
  assert.deepEqual(parseRiskList('risk one\nrisk two'), ['risk one', 'risk two']);
  assert.equal(validateHarnessText('  goal  ', 'Goal', HARNESS_MAX_GOAL_CHARS), 'goal');
  assert.throws(() => validateHarnessText('   ', 'Goal', HARNESS_MAX_GOAL_CHARS), /Enter Goal/);
  assert.throws(() => validateHarnessText('x'.repeat(HARNESS_MAX_GOAL_CHARS + 1), 'Goal', HARNESS_MAX_GOAL_CHARS), /500 characters/);
});

test('retry numbers accept numeric strings and enforce bounds', () => {
  assert.deepEqual(validateRetryNumbers({ attempt: '2', maxAttempts: '3', usedTurns: '4', usedMinutes: '1.5', usedCostUsd: '0.25' }), {
    attempt: 2, maxAttempts: 3, usedTurns: 4, usedMinutes: 1.5, usedCostUsd: 0.25,
  });
  assert.throws(() => validateRetryNumbers({ attempt: 0, maxAttempts: 3, usedTurns: 0, usedMinutes: 0, usedCostUsd: 0 }), /Attempt/);
  assert.throws(() => validateRetryNumbers({ attempt: 1, maxAttempts: 6, usedTurns: 0, usedMinutes: 0, usedCostUsd: 0 }), /Max attempts/);
  assert.throws(() => validateRetryNumbers({ attempt: 1, maxAttempts: 3, usedTurns: 1.5, usedMinutes: 0, usedCostUsd: 0 }), /Used turns/);
  assert.throws(() => validateRetryNumbers({ attempt: 1, maxAttempts: 3, usedTurns: 0, usedMinutes: -1, usedCostUsd: 0 }), /Used minutes/);
});

test('runner start/finish, lease and handoff parsers validate the camelCase contracts', () => {
  assert.deepEqual(parseRunnerStartResult({ taskId: 'task-1', checkpoint, worktree, leaseCount: 2 }), {
    taskId: 'task-1', checkpoint, worktree, leaseCount: 2,
  });
  assert.throws(() => parseRunnerStartResult({ taskId: 'task-1', checkpoint, worktree, leaseCount: -1 }), /malformed runner start/);
  assert.deepEqual(parseRunnerFinishResult({ taskId: 'task-1', verified: true, report, handoff }), {
    taskId: 'task-1', verified: true, report, handoff,
  });
  assert.throws(() => parseRunnerFinishResult({ taskId: 'task-1', verified: true, report: { ok: true }, handoff }), /verification report/);
  assert.deepEqual(parseHandoffPacket(handoff), handoff);
  assert.throws(() => parseHandoffPacket({ ...handoff, filesChanged: 'src/a.ts' }), /handoff packet/);
  assert.deepEqual(parseHandoffs([handoff]), [handoff]);
  assert.throws(() => parseHandoffs({}), /handoff list/);

  const leases = [{ taskId: 'task-1', agentId: 'agent-1', patterns: ['src/ui/**'], claimedAt: 1700000000000 }];
  assert.deepEqual(parseLeases(leases), leases);
  assert.throws(() => parseLeases([{ ...leases[0], patterns: 'src/ui/**' }]), /malformed lease/);
  const conflicts = [{ requestedPattern: 'src/ui/a.ts', heldByAgent: 'agent-1', heldByTask: 'task-1', heldPattern: 'src/ui/**' }];
  assert.deepEqual(parseLeaseConflicts(conflicts), conflicts);
  assert.throws(() => parseLeaseConflicts({}), /lease conflict/);
});

test('retry plan parser validates nested handoff packet', () => {
  const plan = {
    shouldRetry: true,
    attempt: 2,
    maxAttempts: 3,
    reason: 'tests failed',
    handoffPacket: {
      attempt: 2, maxAttempts: 3, recommendedModel: 'nova', reflectionLessons: ['lesson'],
      diagnostics: [], summary: 'try again',
    },
  };
  assert.deepEqual(parseRunnerRetryPlan(plan), plan);
  assert.throws(() => parseRunnerRetryPlan({ ...plan, handoffPacket: { ...plan.handoffPacket, reflectionLessons: 'nope' } }), /retry handoff/);
  assert.throws(() => parseRunnerRetryPlan({ ...plan, attempt: '2' }), /retry plan/);
});
