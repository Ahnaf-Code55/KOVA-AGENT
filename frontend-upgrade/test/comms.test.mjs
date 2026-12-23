import test from 'node:test';
import assert from 'node:assert/strict';
import {
  channelLabel,
  contactIdFromName,
  deliveryLabel,
  formatCommsTime,
  isMessageRecord,
  isPersonRecord,
  mergePersonMessages,
  messageUtf8Bytes,
  personInitials,
} from '../src/comms.ts';

const person = {
  workspaceId: 'company',
  id: 'maya',
  name: 'Maya Lin',
  role: 'Engineer',
  email: 'maya@example.com',
  channel: 'internal',
  updatedAt: 1000,
};

const message = {
  id: 'msg-1',
  workspaceId: 'company',
  personId: 'maya',
  channel: 'internal',
  direction: 'outbound',
  body: 'Hello',
  deliveryStatus: 'sent',
  createdAt: 1000,
};

test('comms guards accept backend records and reject malformed or unsafe values', () => {
  assert.equal(isPersonRecord(person), true);
  assert.equal(isPersonRecord({ ...person, channel: 'pigeon' }), false);
  assert.equal(isPersonRecord({ ...person, id: 'bad id' }), false);
  assert.equal(isPersonRecord({ ...person, name: '  ' }), false);
  assert.equal(isPersonRecord({ ...person, workspaceId: '../personal' }), false);

  assert.equal(isMessageRecord(message), true);
  assert.equal(isMessageRecord({ ...message, direction: 'sideways' }), false);
  assert.equal(isMessageRecord({ ...message, channel: 'other' }), false);
  assert.equal(isMessageRecord({ ...message, createdAt: Number.NaN }), false);
  assert.equal(isMessageRecord({ ...message, body: 42 }), false);
});

test('comms formatters stay readable for unknown times and channels', () => {
  assert.equal(personInitials('Maya Lin'), 'ML');
  assert.equal(personInitials('Ahnaf'), 'AH');
  assert.equal(personInitials('   '), '?');
  assert.equal(channelLabel('email'), 'Email');
  assert.equal(channelLabel('slack'), 'Slack');
  assert.equal(deliveryLabel('queued'), 'Queued');
  assert.equal(formatCommsTime(Number.NaN), 'Unknown time');
  assert.equal(messageUtf8Bytes('héllo'), 6);
});

test('message merge deduplicates by id, sorts chronologically and caps history', () => {
  const second = { ...message, id: 'msg-2', body: 'Second', createdAt: 2000 };
  const first = { ...message, id: 'msg-1', body: 'First', createdAt: 1000 };
  const duplicate = { ...message, id: 'msg-1', body: 'Updated', createdAt: 1000 };
  assert.deepEqual(
    mergePersonMessages([second], [first, duplicate]).map((item) => [item.id, item.body]),
    [['msg-1', 'Updated'], ['msg-2', 'Second']],
  );
  const capped = mergePersonMessages([first], [second], 1);
  assert.deepEqual(capped.map((item) => item.id), ['msg-2']);
});

test('contact IDs are slugged unique and within the backend limit', () => {
  assert.equal(contactIdFromName('Maya Lin'), 'maya-lin');
  assert.equal(contactIdFromName('  Maya   Lin  '), 'maya-lin');
  assert.equal(contactIdFromName('Maya Lin', ['maya-lin']), 'maya-lin-2');
  assert.equal(contactIdFromName('Maya Lin', ['maya-lin', 'maya-lin-2']), 'maya-lin-3');
  assert.equal(contactIdFromName('***'), 'contact');
  const long = contactIdFromName('a'.repeat(200), ['a'.repeat(80)]);
  assert.ok(long.length <= 96);
  assert.match(long, /^[a-z0-9_-]+$/);
});
