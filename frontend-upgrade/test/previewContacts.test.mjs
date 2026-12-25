import test from 'node:test';
import assert from 'node:assert/strict';
import { readPreviewContacts, savePreviewContacts } from '../src/previewContacts.ts';

test('preview contacts remain scoped to the selected workspace', () => {
  const storage = new Map();
  globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  const person = { workspaceId: 'company', id: 'maya', name: 'Maya', role: '', email: '', channel: 'internal', updatedAt: 1 };
  const other = { ...person, workspaceId: 'personal', id: 'rafi' };
  assert.equal(savePreviewContacts('company', [person, other]), true);
  assert.deepEqual(readPreviewContacts('company', []), [person]);
  assert.deepEqual(readPreviewContacts('personal', []), []);
  storage.set('kova-preview-contacts:company', '{bad json');
  assert.deepEqual(readPreviewContacts('company', [person]), [person]);
  delete globalThis.localStorage;
});
