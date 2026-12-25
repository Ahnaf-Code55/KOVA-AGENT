import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_CHAT_SESSIONS,
  loadChatSessions,
  prependChatSession,
  removeChatSession,
  saveChatSessions,
  sessionTitleFromPrompt,
} from '../src/chatSessions.ts';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, String(value)); },
  };
}

test('sessionTitleFromPrompt strips control chars, collapses whitespace, and caps length', () => {
  assert.equal(sessionTitleFromPrompt('\n\u0007  Plan   v2.4   release \n second line'), 'Plan v2.4 release');
  assert.equal(sessionTitleFromPrompt('   \n  '), 'Untitled session');
  const long = sessionTitleFromPrompt('a'.repeat(80));
  assert.equal(long.length, 44);
  assert.ok(long.endsWith('…'));
});

test('prependChatSession deduplicates, caps at MAX_CHAT_SESSIONS, and persists safely', () => {
  const store = memoryStorage();
  let sessions = [];
  for (let i = 0; i < MAX_CHAT_SESSIONS + 4; i++) {
    const res = prependChatSession(sessions, `Prompt ${i}`, 1000 + i);
    assert.ok(res);
    sessions = res.sessions;
  }
  assert.equal(sessions.length, MAX_CHAT_SESSIONS);
  assert.equal(sessions[0].title, `Prompt ${MAX_CHAT_SESSIONS + 3}`);
  const dup = prependChatSession(sessions, `Prompt ${MAX_CHAT_SESSIONS + 3}`, 9999);
  assert.ok(dup);
  assert.equal(dup.sessions.length, MAX_CHAT_SESSIONS);
  assert.equal(dup.sessions[0].createdAt, 9999);

  assert.equal(saveChatSessions('ws-1', dup.sessions, store), true);
  assert.equal(loadChatSessions('ws-1', store).length, MAX_CHAT_SESSIONS);
  assert.equal(loadChatSessions('ws-2', store).length, 0);

  const afterRemove = removeChatSession(dup.sessions, dup.created.id);
  assert.equal(afterRemove.length, MAX_CHAT_SESSIONS - 1);
});

test('loadChatSessions drops malformed entries safely', () => {
  const store = memoryStorage();
  store.setItem('kova-chat-sessions-bad', JSON.stringify([
    { id: 'ok', title: 'Valid', draft: 'hello', createdAt: 123 },
    { id: '', title: 'Bad', draft: 'x', createdAt: 123 },
    { id: 'nan', title: 'Bad', draft: 'x', createdAt: 'nope' },
    null,
  ]));
  const loaded = loadChatSessions('bad', store);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].id, 'ok');
});
