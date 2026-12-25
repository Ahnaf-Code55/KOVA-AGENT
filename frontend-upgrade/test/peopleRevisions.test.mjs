import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  bumpContactsRevision,
  bumpMessagesRevision,
  initialPeopleRevisions,
} from '../src/peopleRevisions.ts';

const peopleBackendSource = readFileSync(
  new URL('../src/screens/PeopleBackend.tsx', import.meta.url),
  'utf8',
);
const peopleControllerSource = readFileSync(
  new URL('../src/peopleController.ts', import.meta.url),
  'utf8',
);

test('retrying a message thread only bumps the messages revision', () => {
  const start = initialPeopleRevisions;
  const retried = bumpMessagesRevision(start);
  assert.deepEqual(retried, { contacts: 0, messages: 1 });
  assert.deepEqual(start, { contacts: 0, messages: 0 });
  assert.equal(retried.contacts, start.contacts);
  assert.notEqual(retried, start);

  const retriedTwice = bumpMessagesRevision(retried);
  assert.deepEqual(retriedTwice, { contacts: 0, messages: 2 });
  assert.equal(retriedTwice.contacts, 0);
});

test('refreshing contacts only bumps the contacts revision', () => {
  const start = bumpMessagesRevision(initialPeopleRevisions);
  const refreshed = bumpContactsRevision(start);
  assert.deepEqual(refreshed, { contacts: 1, messages: 1 });
  assert.equal(refreshed.messages, start.messages);
  assert.notEqual(refreshed, start);
});

test('PeopleBackend wires Retry messages to a thread-only controller retry', () => {
  const retryButton = peopleBackendSource.match(
    /<button[^>]*onClick=\{([^}]+)\}[^>]*>\s*Retry messages\s*<\/button>/s,
  );
  assert.ok(retryButton, 'Retry messages button not found');
  assert.match(retryButton[1], /controller\.retryThreadMessages\(\)/);
  assert.doesNotMatch(retryButton[1], /\brefresh\b/);

  assert.match(
    peopleControllerSource,
    /async function retryThreadMessages\(\): Promise<void> \{[\s\S]*?revisions = bumpMessagesRevision\(revisions\);[\s\S]*?return loadMessagesFor\(workspaceId, person\);/,
  );
  assert.match(
    peopleControllerSource,
    /async function refreshContacts\(\): Promise<void> \{[\s\S]*?revisions = bumpContactsRevision\(revisions\);[\s\S]*?return loadPeople\(\);/,
  );
  // Refreshing contacts must stay contacts-only: it bumps the contacts
  // revision and reloads the people list, never a single message thread.
  const refreshStart = peopleControllerSource.indexOf('async function refreshContacts');
  assert.ok(refreshStart >= 0, 'refreshContacts not found');
  const refreshBlock = peopleControllerSource.slice(refreshStart, refreshStart + 400);
  assert.match(refreshBlock, /bumpContactsRevision\(revisions\)/);
  assert.doesNotMatch(refreshBlock, /loadMessagesFor\(/);
  assert.doesNotMatch(peopleBackendSource, /\bsetRevision\(/);
});
