import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MALFORMED_HARNESS_DATA,
  MALFORMED_LEASE_CONFLICTS,
  isConflict,
  isHandoff,
  isLease,
  parseConflictList,
  parseHandoffList,
  parseLeaseList,
} from '../src/liveDashboard.ts';

const lease = { taskId: 'task-42', agentId: 'atlas', patterns: ['src-tauri/src/**', 'frontend-upgrade/src/**'] };
const handoff = { taskId: 'task-41', fromAgent: 'codeops', toAgent: 'atlas', verifyStatus: 'passed' };
const conflict = { requestedPattern: 'src-tauri/src/relay.rs', heldByAgent: 'codeops', heldByTask: 'task-43' };

test('harness guards accept valid records and reject malformed fields', () => {
  assert.equal(isLease(lease), true);
  assert.equal(isLease({ ...lease, taskId: '' }), false);
  assert.equal(isLease({ ...lease, agentId: 42 }), false);
  assert.equal(isLease({ ...lease, patterns: 'src/**' }), false);
  assert.equal(isLease({ ...lease, patterns: ['src/**', ''] }), false);
  assert.equal(isLease(null), false);
  assert.equal(isLease([]), false);

  assert.equal(isHandoff(handoff), true);
  assert.equal(isHandoff({ ...handoff, fromAgent: '' }), false);
  assert.equal(isHandoff({ ...handoff, toAgent: null }), false);
  assert.equal(isHandoff({ ...handoff, verifyStatus: 1 }), false);

  assert.equal(isConflict(conflict), true);
  assert.equal(isConflict({ ...conflict, requestedPattern: '   ' }), false);
  assert.equal(isConflict({ ...conflict, heldByAgent: 7 }), false);
  assert.equal(isConflict({ ...conflict, heldByTask: undefined }), false);
});

test('parse helpers accept empty and valid lists and return defensive copies', () => {
  assert.deepEqual(parseLeaseList([]), []);
  assert.deepEqual(parseHandoffList([]), []);
  assert.deepEqual(parseConflictList([]), []);

  const leases = parseLeaseList([lease]);
  assert.deepEqual(leases, [lease]);
  assert.notEqual(leases[0], lease);
  assert.notEqual(leases[0].patterns, lease.patterns);

  const handoffs = parseHandoffList([handoff]);
  assert.deepEqual(handoffs, [handoff]);
  assert.notEqual(handoffs[0], handoff);

  const conflicts = parseConflictList([conflict]);
  assert.deepEqual(conflicts, [conflict]);
  assert.notEqual(conflicts[0], conflict);
});

test('parse helpers reject mixed or malformed lists instead of silently dropping entries', () => {
  const badLease = { ...lease, taskId: 'task-99', patterns: ['ok', 5] };
  assert.throws(() => parseLeaseList([lease, badLease]), new RegExp(MALFORMED_HARNESS_DATA.replaceAll('.', '\\.')));
  assert.throws(() => parseLeaseList([lease, { ...badLease }]), /malformed harness data/);
  assert.throws(() => parseLeaseList(null), /malformed harness data/);
  assert.throws(() => parseLeaseList({ leases: [lease] }), /malformed harness data/);

  const badHandoff = { ...handoff, taskId: '' };
  assert.throws(() => parseHandoffList([handoff, badHandoff]), /malformed harness data/);
  assert.throws(() => parseHandoffList([handoff, null]), /malformed harness data/);
  assert.throws(() => parseHandoffList('handoffs'), /malformed harness data/);

  const badConflict = { ...conflict, heldByAgent: 42 };
  assert.throws(() => parseConflictList([conflict, badConflict]), /malformed lease conflicts/);
  assert.throws(() => parseConflictList([{ nope: true }]), new RegExp(MALFORMED_LEASE_CONFLICTS.replaceAll('.', '\\.')));
  assert.throws(() => parseConflictList(undefined), /malformed lease conflicts/);
});
