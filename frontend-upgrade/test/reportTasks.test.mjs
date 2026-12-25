import test from 'node:test';
import assert from 'node:assert/strict';
import { taskCounts } from '../src/reportTasks.ts';

test('counts tasks in status order, including empty statuses', () => {
  assert.deepEqual(taskCounts([]), [0, 0, 0, 0]);
  assert.deepEqual(taskCounts([{ status: 'done' }, { status: 'todo' }, { status: 'done' }, { status: 'review' }]), [1, 0, 1, 2]);
});
