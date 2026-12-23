import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createTaskRecord,
  duplicateTaskRecord,
  extractWorkspaceTasks,
  formatDueDateInput,
  formatTaskTime,
  isTaskRecord,
  mergeWorkspaceTasks,
  nextTaskId,
  sortTasks,
  taskProgressCounts,
  taskStatusLabel,
  toggleTaskProgressItem,
  updateTaskStatus,
} from '../src/tasks.ts';

const actor = { kind: 'human', name: 'Maya' };
const task = {
  id: 'task-1000',
  workspaceId: 'company',
  title: 'Finalize release scope',
  description: 'Confirm features for v2.4.',
  area: 'Engineering',
  status: 'todo',
  assignee: actor,
  supervisor: { kind: 'human', name: 'Ahnaf' },
  due: 'Due Jan 29',
  progress: [{ id: 'task-1000-p1', label: 'Define the next concrete step', done: false }],
  activity: [{
    id: 'task-1000-a1',
    actor: 'You',
    action: 'created this task',
    at: 1000,
    detail: 'Saved to the workspace task store.',
    kind: 'human',
  }],
  createdAt: 1000,
  updatedAt: 1000,
};

test('task guards accept backend records and reject malformed values', () => {
  assert.equal(isTaskRecord(task), true);
  assert.equal(isTaskRecord({ ...task, id: 'bad id' }), false);
  assert.equal(isTaskRecord({ ...task, workspaceId: '../personal' }), false);
  assert.equal(isTaskRecord({ ...task, title: '   ' }), false);
  assert.equal(isTaskRecord({ ...task, title: 'a'.repeat(161) }), false);
  assert.equal(isTaskRecord({ ...task, status: 'blocked' }), false);
  assert.equal(isTaskRecord({ ...task, assignee: { kind: 'robot', name: 'X' } }), false);
  assert.equal(isTaskRecord({ ...task, supervisor: { kind: 'human', name: '' } }), false);
  assert.equal(isTaskRecord({ ...task, progress: 'done' }), false);
  assert.equal(isTaskRecord({ ...task, activity: [{ ...task.activity[0], at: Number.NaN }] }), false);
  assert.equal(isTaskRecord({ ...task, updatedAt: Number.POSITIVE_INFINITY }), false);
});

test('task extraction filters workspace records and preserves other raw entries on merge', () => {
  const personal = { ...task, id: 'task-2000', workspaceId: 'personal', updatedAt: 2000 };
  const malformed = { id: 'legacy-task', owner: 'dwight', status: 'todo' };
  const doc = { version: 1, tasks: [task, personal, malformed] };

  const company = extractWorkspaceTasks(doc, 'company');
  assert.deepEqual(company.map((item) => item.id), ['task-1000']);
  assert.deepEqual(extractWorkspaceTasks(doc, 'personal').map((item) => item.id), ['task-2000']);
  assert.throws(() => extractWorkspaceTasks({ tasks: 'nope' }, 'company'));

  const updated = { ...task, title: 'Updated scope', updatedAt: 3000 };
  const merged = mergeWorkspaceTasks(doc, 'company', [updated]);
  assert.equal(merged.version, 1);
  assert.equal(merged.tasks.length, 3);
  assert.equal(merged.tasks.some((item) => item.id === 'task-2000'), true);
  assert.equal(merged.tasks.some((item) => item.id === 'legacy-task'), true);
  assert.equal(merged.tasks.find((item) => item.id === 'task-1000').title, 'Updated scope');
});

test('task creation validates inputs and creates scoped records', () => {
  const created = createTaskRecord('company', {
    title: '  Write release notes  ',
    description: '',
    area: 'Product',
    status: 'review',
    assignee: { kind: 'agent', name: 'Atlas' },
    supervisor: actor,
    due: 'Due Feb 2',
  }, 5000, ['task-5000']);

  assert.equal(created.id, 'task-5000-2');
  assert.equal(created.workspaceId, 'company');
  assert.equal(created.title, 'Write release notes');
  assert.equal(created.description, 'No description added yet.');
  assert.equal(created.assignee.kind, 'agent');
  assert.equal(isTaskRecord(created), true);
  assert.throws(() => createTaskRecord('company', {
    title: ' ',
    description: '',
    area: 'Product',
    status: 'todo',
    assignee: actor,
    supervisor: actor,
    due: '',
  }, 6000));
  assert.throws(() => createTaskRecord('../bad', {
    title: 'Bad',
    description: '',
    area: 'Product',
    status: 'todo',
    assignee: actor,
    supervisor: actor,
    due: '',
  }, 6000));
  assert.equal(nextTaskId(6000, []), 'task-6000');
});

test('task mutations update status, progress and activity without mutating inputs', () => {
  const moved = updateTaskStatus(task, 'done', 2000);
  assert.equal(moved.status, 'done');
  assert.equal(moved.completed, 'Completed');
  assert.equal(moved.activity.length, 2);
  assert.equal(moved.activity[0].action, 'moved the task to Done');
  assert.equal(task.status, 'todo');

  const toggled = toggleTaskProgressItem(moved, 'task-1000-p1', 3000);
  assert.equal(toggled.progress[0].done, true);
  assert.equal(toggled.activity[0].actor, 'You');
  assert.equal(toggled.activity[0].action, 'updated task progress');
  assert.deepEqual(taskProgressCounts(toggled), { done: 1, total: 1 });

  const same = toggleTaskProgressItem(toggled, 'missing', 4000);
  assert.equal(same, toggled);

  const copy = duplicateTaskRecord(toggled, 5000, [toggled.id]);
  assert.equal(copy.status, 'todo');
  assert.equal(copy.title, 'Finalize release scope (copy)');
  assert.equal(isTaskRecord(copy), true);
});

test('task ordering, labels and date formatting stay deterministic', () => {
  const newer = { ...task, id: 'task-2000', updatedAt: 2000 };
  const older = { ...task, id: 'task-1000', updatedAt: 1000 };
  assert.deepEqual(
    sortTasks([older, newer]).map((item) => item.id),
    ['task-2000', 'task-1000'],
  );
  assert.equal(taskStatusLabel('progress'), 'In progress');
  assert.equal(taskStatusLabel('review'), 'Needs review');
  assert.equal(taskStatusLabel('custom'), 'custom');
  assert.equal(formatDueDateInput('2027-01-29'), 'Due Jan 29');
  assert.equal(formatDueDateInput(''), 'No due date');
  assert.equal(formatDueDateInput('bad'), 'No due date');
  assert.equal(formatTaskTime(Number.NaN), 'Unknown time');
});
