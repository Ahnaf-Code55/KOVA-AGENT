import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HISTORY_LIST_LIMIT,
  HISTORY_MAX_TEXT_CHARS,
  parseHistoryRow,
  parseHistoryRows,
  validateHistoryAgentId,
  validateHistoryText,
  validateHistoryWorkspaceId,
} from '../src/sessionHistory.ts';

const row = (overrides = {}) => ({
  id: 1,
  workspaceId: 'company',
  agentId: 'atlas-a2',
  text: 'listed files',
  createdAt: 1700000000000,
  ...overrides,
});

test('session history input validation mirrors workspace scoping', () => {
  assert.equal(validateHistoryWorkspaceId(' company '), 'company');
  assert.throws(() => validateHistoryWorkspaceId('bad workspace'), /Workspace ID/);
  assert.throws(() => validateHistoryWorkspaceId(''), /Workspace ID/);
  assert.equal(validateHistoryAgentId(' atlas-a2 '), 'atlas-a2');
  assert.throws(() => validateHistoryAgentId('bad agent'), /Agent ID/);
  assert.equal(validateHistoryText('  ran tests  '), 'ran tests');
  assert.throws(() => validateHistoryText('   '), /note/);
  assert.throws(() => validateHistoryText('x'.repeat(HISTORY_MAX_TEXT_CHARS + 1)), /8192/);
  assert.throws(() => validateHistoryText('bad\0text'), /NUL/);
});

test('history parsers validate rows, scope and caps', () => {
  assert.deepEqual(parseHistoryRow(row(), 'company'), row());
  assert.throws(() => parseHistoryRow(row({ workspaceId: 'personal' }), 'company'), /malformed/);
  assert.throws(() => parseHistoryRow({ ...row(), id: '1' }, 'company'), /malformed/);
  assert.throws(() => parseHistoryRows({}, 'company'), /malformed/);
  const rows = [
    row({ id: 1 }),
    row({ id: 2, workspaceId: 'personal' }),
    row({ id: 3, text: 'x'.repeat(HISTORY_MAX_TEXT_CHARS + 10) }),
    { id: 4, workspaceId: 'company' },
  ];
  const parsed = parseHistoryRows(rows, 'company');
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed.map(item => item.id), [1, 3]);
  assert.ok(parsed[1].text.endsWith('…'));
  assert.equal(parsed[1].text.length, HISTORY_MAX_TEXT_CHARS);
  const many = Array.from({ length: HISTORY_LIST_LIMIT + 5 }, (_, index) => row({ id: index + 1 }));
  assert.equal(parseHistoryRows(many, 'company').length, HISTORY_LIST_LIMIT);
  assert.equal(parseHistoryRows(many, 'company', 3).length, 3);
});
