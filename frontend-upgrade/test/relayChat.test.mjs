import test from 'node:test';
import assert from 'node:assert/strict';
import {
  belongsToWorkspace,
  formatRelayTime,
  isRelayMessage,
  isRelayStatus,
  isRoomMessage,
  isValidRoomId,
  mergeRelayMessages,
  relayDateTime,
} from '../src/relayChat.ts';

const message = (overrides = {}) => ({
  id: 'rel-1-1',
  workspaceId: 'company',
  roomId: 'general',
  sender: 'rahat',
  body: 'hello',
  sentAt: 1000,
  ...overrides,
});

test('room ids mirror the backend validation rule', () => {
  assert.equal(isValidRoomId('general'), true);
  assert.equal(isValidRoomId('shared-office_1'), true);
  assert.equal(isValidRoomId(''), false);
  assert.equal(isValidRoomId('../escape'), false);
  assert.equal(isValidRoomId('a/b'), false);
  assert.equal(isValidRoomId('has space'), false);
  assert.equal(isValidRoomId('x'.repeat(65)), false);
  assert.equal(isValidRoomId('café'), false);
});

test('relay messages must have a valid shape', () => {
  assert.equal(isRelayMessage(message()), true);
  assert.equal(isRelayMessage(message({ workspaceId: undefined })), true);
  assert.equal(isRelayMessage(null), false);
  assert.equal(isRelayMessage('hello'), false);
  assert.equal(isRelayMessage(message({ id: '' })), false);
  assert.equal(isRelayMessage(message({ roomId: '../evil' })), false);
  assert.equal(isRelayMessage(message({ sender: 7 })), false);
  assert.equal(isRelayMessage(message({ body: null })), false);
  assert.equal(isRelayMessage(message({ sentAt: Number.NaN })), false);
  assert.equal(isRelayMessage(message({ sentAt: '1000' })), false);
  assert.equal(isRelayMessage(message({ workspaceId: 3 })), false);
});

test('live events are scoped strictly to the active workspace and room', () => {
  const event = message();
  assert.equal(belongsToWorkspace(event, 'company'), true);
  assert.equal(belongsToWorkspace(event, 'personal'), false);
  assert.equal(belongsToWorkspace(message({ workspaceId: undefined }), 'company'), false);

  assert.equal(isRoomMessage(event, 'company', 'general'), true);
  assert.equal(isRoomMessage(event, 'personal', 'general'), false);
  assert.equal(isRoomMessage(event, 'company', 'random'), false);
  assert.equal(isRoomMessage(message({ workspaceId: undefined }), 'company', 'general'), true);
});

test('message merge deduplicates by id, sorts chronologically and caps history', () => {
  const first = message({ id: 'b', sentAt: 2000, body: 'second' });
  const duplicate = message({ id: 'b', sentAt: 2000, body: 'second (echo)' });
  const earlier = message({ id: 'a', sentAt: 1000, body: 'first' });
  assert.deepEqual(mergeRelayMessages([first], [duplicate, earlier]), [earlier, duplicate]);

  const many = Array.from({ length: 8 }, (_, index) => message({ id: `m-${index}`, sentAt: index }));
  const capped = mergeRelayMessages(many.slice(0, 5), many.slice(5), 3);
  assert.deepEqual(capped.map(item => item.id), ['m-5', 'm-6', 'm-7']);
});

test('relay status and timestamps are validated defensively', () => {
  const status = { running: true, host: '127.0.0.1', port: 48120, url: 'http://127.0.0.1:48120', authEnabled: false, rooms: 1, totalMessages: 2 };
  assert.equal(isRelayStatus(status), true);
  assert.equal(isRelayStatus({ ...status, running: 'yes' }), false);
  assert.equal(isRelayStatus({ ...status, totalMessages: undefined }), false);
  assert.equal(isRelayStatus(null), false);

  assert.equal(formatRelayTime(Number.NaN), 'Unknown time');
  assert.equal(relayDateTime(Number.POSITIVE_INFINITY), undefined);
  assert.equal(typeof relayDateTime(0), 'string');
});
