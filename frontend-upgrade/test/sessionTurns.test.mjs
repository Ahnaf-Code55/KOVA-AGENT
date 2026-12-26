import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deleteSessionTurns,
  loadSessionTurns,
  MAX_SAVED_TOOL_CALLS,
  MAX_SAVED_TOOL_OUTPUT,
  MAX_SAVED_TURNS,
  pruneOrphanedSessionTurns,
  saveSessionTurns,
} from '../src/sessionTurns.ts';

function createMemoryStorage() {
  const store = new Map();
  return {
    store,
    get length() { return store.size; },
    key: i => Array.from(store.keys())[i] ?? null,
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: k => { store.delete(k); },
  };
}

test('session turns round-trip cleanly, cap history, and delete without throwing', () => {
  const ls = createMemoryStorage();
  globalThis.localStorage = ls;

  const turns = Array.from({ length: MAX_SAVED_TURNS + 5 }, (_, i) => ({
    id: `t-${i}`,
    mode: 'engine',
    prompt: `Prompt ${i}`,
    output: `Answer ${i}`,
    error: '',
    bin: 'openrouter · glm',
    status: 'done',
  }));

  saveSessionTurns('company', 'chat-123', 'eng-abc', turns);
  const loaded = loadSessionTurns('company', 'chat-123');
  assert.equal(loaded.engineSessionId, 'eng-abc');
  assert.equal(loaded.turns.length, MAX_SAVED_TURNS);
  assert.equal(loaded.turns[0].id, 't-5');

  deleteSessionTurns('company', 'chat-123');
  assert.equal(loadSessionTurns('company', 'chat-123').turns.length, 0);
});

test('saveSessionTurns caps toolCalls at write time and persists running turns as Interrupted error', () => {
  const ls = createMemoryStorage();
  globalThis.localStorage = ls;

  const hugeToolCalls = Array.from({ length: MAX_SAVED_TOOL_CALLS + 15 }, (_, i) => ({
    call_id: `call-${i}-${'x'.repeat(200)}`,
    name: `tool-${i}-${'n'.repeat(120)}`,
    ok: i % 2 === 0,
    output: 'z'.repeat(MAX_SAVED_TOOL_OUTPUT + 500),
  }));
  hugeToolCalls.unshift({ invalid: true });

  saveSessionTurns('company', 'chat-live', 'eng-live', [
    {
      id: 't-running',
      mode: 'engine',
      prompt: 'Run check',
      output: 'partial output',
      error: '',
      bin: 'openrouter · glm',
      toolCalls: hugeToolCalls,
      chainStatus: 'error',
      status: 'running',
    },
    {
      id: 't-running-msg',
      mode: 'engine',
      prompt: 'Run check 2',
      output: '',
      error: 'Custom interruption',
      bin: 'openrouter · glm',
      status: 'running',
    },
  ]);

  const raw = JSON.parse(ls.getItem('kova-session-turns:company:chat-live'));
  assert.equal(raw.turns[0].status, 'error');
  assert.equal(raw.turns[0].error, 'Interrupted');
  assert.equal(raw.turns[0].chainStatus, 'error');
  assert.equal(raw.turns[0].toolCalls.length, MAX_SAVED_TOOL_CALLS - 1);
  assert.equal(raw.turns[0].toolCalls[0].call_id.length, 120);
  assert.equal(raw.turns[0].toolCalls[0].name.length, 80);
  assert.equal(raw.turns[0].toolCalls[0].output.length, MAX_SAVED_TOOL_OUTPUT);

  assert.equal(raw.turns[1].status, 'error');
  assert.equal(raw.turns[1].error, 'Custom interruption');

  const loaded = loadSessionTurns('company', 'chat-live');
  assert.equal(loaded.turns[0].status, 'error');
  assert.equal(loaded.turns[0].error, 'Interrupted');
  assert.equal(loaded.turns[0].chainStatus, 'error');
});

test('pruneOrphanedSessionTurns removes only orphaned keys in the target scope', () => {
  const ls = createMemoryStorage();
  ls.setItem('kova-session-turns:company:keep-1', '{}');
  ls.setItem('kova-session-turns:company:orphan-1', '{}');
  ls.setItem('kova-session-turns:company:orphan-2', '{}');
  ls.setItem('kova-session-turns:personal:other-ws', '{}');
  ls.setItem('kova-theme', 'dark');

  const removed = pruneOrphanedSessionTurns('company', ['keep-1'], ls);
  assert.equal(removed, 2);
  assert.equal(ls.store.has('kova-session-turns:company:keep-1'), true);
  assert.equal(ls.store.has('kova-session-turns:company:orphan-1'), false);
  assert.equal(ls.store.has('kova-session-turns:company:orphan-2'), false);
  assert.equal(ls.store.has('kova-session-turns:personal:other-ws'), true);
  assert.equal(ls.store.has('kova-theme'), true);
});
