import test from 'node:test';
import assert from 'node:assert/strict';
import {
  agentIdFromName,
  createAgentRecord,
  departmentOptions,
  extractWorkspaceAgents,
  formatAgentTime,
  isAiAgentRecord,
  tasksForAgent,
  toAiAgentInput,
  updateAgentRecord,
} from '../src/aiTeam.ts';

const agent = {
  workspaceId: 'company',
  id: 'eng-atlas',
  name: 'Atlas',
  role: 'Engineering orchestrator',
  kind: 'orchestrator',
  department: 'Engineering',
  icon: 'brand',
  provider: 'Codex',
  device: 'Workstation',
  online: true,
  status: 'Ready',
  permissions: 'Read-only',
  budget: '$2.00',
  approvals: 'Required',
  actionLabel: 'Review assigned tasks',
  memory: [{
    id: 'eng-atlas-mem1',
    label: 'Scope',
    value: 'Release review',
  }],
  createdAt: 1000,
  updatedAt: 1000,
};

test('AI agent guards accept backend records and reject malformed values', () => {
  assert.equal(isAiAgentRecord(agent), true);
  assert.equal(isAiAgentRecord({ ...agent, id: 'bad id' }), false);
  assert.equal(isAiAgentRecord({ ...agent, workspaceId: '../personal' }), false);
  assert.equal(isAiAgentRecord({ ...agent, name: '  ' }), false);
  assert.equal(isAiAgentRecord({ ...agent, name: 'a'.repeat(81) }), false);
  assert.equal(isAiAgentRecord({ ...agent, kind: 'robot' }), false);
  assert.equal(isAiAgentRecord({ ...agent, icon: 'unknown-icon' }), false);
  assert.equal(isAiAgentRecord({ ...agent, provider: '' }), false);
  assert.equal(isAiAgentRecord({ ...agent, online: 'yes' }), false);
  assert.equal(isAiAgentRecord({ ...agent, status: 'Sleeping' }), false);
  assert.equal(isAiAgentRecord({ ...agent, permissions: 'Admin' }), false);
  assert.equal(isAiAgentRecord({ ...agent, budget: '$100.00' }), false);
  assert.equal(isAiAgentRecord({ ...agent, approvals: 'Never' }), false);
  assert.equal(isAiAgentRecord({ ...agent, memory: 'none' }), false);
  assert.equal(isAiAgentRecord({
    ...agent,
    memory: [{ id: 'm1', label: 'Scope', value: '' }],
  }), false);
  assert.equal(isAiAgentRecord({ ...agent, updatedAt: Number.NaN }), false);
});

test('AI agent extraction filters records to the active workspace and sorts deterministically', () => {
  const older = { ...agent, id: 'eng-atlas', name: 'Atlas', updatedAt: 1000 };
  const newer = { ...agent, id: 'eng-forge', name: 'Forge', kind: 'employee', updatedAt: 2000 };
  const personal = { ...agent, id: 'personal-lyra', workspaceId: 'personal', updatedAt: 3000 };
  const malformed = { id: 'legacy', name: 'Legacy' };

  assert.deepEqual(
    extractWorkspaceAgents([older, newer, personal, malformed], 'company').map((item) => item.id),
    ['eng-forge', 'eng-atlas'],
  );
  assert.deepEqual(
    extractWorkspaceAgents([older, newer, personal, malformed], 'personal').map((item) => item.id),
    ['personal-lyra'],
  );
  assert.throws(() => extractWorkspaceAgents({ agents: [] }, 'company'));
  assert.throws(() => extractWorkspaceAgents([], '../bad'));
});

test('department options include defaults plus backend departments', () => {
  assert.deepEqual(
    departmentOptions('company', [
      agent,
      { ...agent, id: 'ops-1', department: 'Operations' },
      { ...agent, id: 'custom-1', department: 'Research' },
    ]),
    ['Engineering', 'Product', 'Design', 'Operations', 'Research'],
  );
  assert.deepEqual(departmentOptions('personal', [agent]), ['Personal', 'Engineering']);
});

test('agent IDs are slugged, unique and bounded', () => {
  assert.equal(agentIdFromName('Atlas Prime'), 'atlas-prime');
  assert.equal(agentIdFromName('  Atlas   Prime  '), 'atlas-prime');
  assert.equal(agentIdFromName('Atlas Prime', ['atlas-prime']), 'atlas-prime-2');
  assert.equal(agentIdFromName('Atlas Prime', ['atlas-prime', 'atlas-prime-2']), 'atlas-prime-3');
  assert.equal(agentIdFromName('***'), 'agent');
  const long = agentIdFromName('a'.repeat(200), ['a'.repeat(88)]);
  assert.ok(long.length <= 96);
  assert.match(long, /^[a-z0-9_.@-]+$/);
});

test('agent creation validates fields and applies workspace defaults', () => {
  const company = createAgentRecord('company', {
    workspace: 'company',
    name: '  Scribe  ',
    role: ' Notes helper ',
    provider: 'Claude',
    device: ' Desk laptop ',
    department: 'Product',
  }, 5000, ['scribe']);

  assert.equal(company.id, 'scribe-2');
  assert.equal(company.name, 'Scribe');
  assert.equal(company.kind, 'employee');
  assert.equal(company.icon, 'sparkle');
  assert.equal(company.permissions, 'Read-only');
  assert.equal(company.createdAt, 5000);
  assert.deepEqual(company.memory, []);
  assert.equal(isAiAgentRecord(company), true);

  const personal = createAgentRecord('personal', {
    workspace: 'personal',
    name: 'LYRA',
    role: 'Personal assistant',
    provider: 'Codex',
    device: 'Phone',
    department: 'Personal',
  }, 6000);
  assert.equal(personal.permissions, 'Local drafts only');

  assert.throws(() => createAgentRecord('company', {
    workspace: 'company',
    name: ' ',
    role: 'Role',
    provider: 'Codex',
    device: 'Laptop',
    department: 'Engineering',
  }, 7000));
  assert.throws(() => createAgentRecord('../bad', {
    workspace: 'company',
    name: 'Name',
    role: 'Role',
    provider: 'Codex',
    device: 'Laptop',
    department: 'Engineering',
  }, 7000));
});

test('agent updates trim fields, preserve creation time and clear memory safely', () => {
  const updated = updateAgentRecord(agent, {
    name: '  Atlas Two ',
    budget: '$5.00',
    memory: [],
  }, 2500);
  assert.equal(updated.name, 'Atlas Two');
  assert.equal(updated.budget, '$5.00');
  assert.deepEqual(updated.memory, []);
  assert.equal(updated.createdAt, 1000);
  assert.equal(updated.updatedAt, 2500);
  assert.equal(agent.name, 'Atlas');

  assert.throws(() => updateAgentRecord(agent, { name: '   ' }, 2600));
  assert.throws(() => updateAgentRecord(agent, {
    memory: [{ id: 'm1', label: 'Bad', value: '   ' }],
  }, 2600));

  const input = toAiAgentInput(updated);
  assert.equal(input.actionLabel, agent.actionLabel);
  assert.equal(input.createdAt, undefined);
  assert.notEqual(input.memory, updated.memory);
});

test('agent task matching uses actor kind and case-insensitive names', () => {
  const tasks = [
    {
      id: 'task-1',
      assignee: { kind: 'agent', name: 'atlas' },
    },
    {
      id: 'task-2',
      assignee: { kind: 'human', name: 'Atlas' },
    },
    {
      id: 'task-3',
      assignee: { kind: 'assistant', name: 'Atlas' },
    },
  ];
  assert.deepEqual(
    tasksForAgent(agent, tasks).map((task) => task.id),
    ['task-1'],
  );
  const assistant = { ...agent, kind: 'assistant', id: 'personal-lyra', name: 'LYRA' };
  assert.deepEqual(
    tasksForAgent(assistant, [
      { id: 'task-4', assignee: { kind: 'assistant', name: 'lyra' } },
      { id: 'task-5', assignee: { kind: 'agent', name: 'LYRA' } },
    ]).map((task) => task.id),
    ['task-4'],
  );
  assert.equal(formatAgentTime(Number.NaN), 'Unknown time');
});
