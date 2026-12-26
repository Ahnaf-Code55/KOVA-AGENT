import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deleteSessionTurns,
  loadSessionTurns,
  MAX_SAVED_TURNS,
  saveSessionTurns,
} from '../src/sessionTurns.ts';

test('session turns round-trip cleanly, cap history, and delete without throwing', () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: k => { store.delete(k); },
  };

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
