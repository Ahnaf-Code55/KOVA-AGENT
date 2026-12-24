import test from 'node:test';
import assert from 'node:assert/strict';
import {
  belongsToWorkspace,
  createRelayChatState,
  filterRooms,
  formatRelayTime,
  isRelayMessage,
  isRelayStatus,
  isRoomMessage,
  isValidRoomId,
  mergeRelayMessages,
  RELAY_MAX_UNREAD,
  relayChatReducer,
  relayDateTime,
  relayRoomKey,
  searchRelayMessages,
  unreadCountFor,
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

const reduce = (state, ...actions) => actions.reduce(relayChatReducer, state);

function loadedWorkspace(workspaceId, rooms, selected = rooms[0]) {
  let state = createRelayChatState(workspaceId);
  state = reduce(state,
    { type: 'rooms_load_started', workspaceId },
    { type: 'rooms_loaded', workspaceId, rooms },
  );
  if (selected && selected !== state.selectedRoom) {
    state = reduce(state, { type: 'room_selected', room: selected });
  }
  return state;
}

function loadedRoom(state, workspaceId, roomId, messages) {
  return reduce(state,
    { type: 'history_load_started', workspaceId, roomId },
    { type: 'history_loaded', workspaceId, roomId, messages },
  );
}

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

test('delayed send responses after a room or workspace switch only touch the original room', () => {
  let state = loadedWorkspace('company', ['general', 'random'], 'general');
  const oldMessage = message({ id: 'old-1', roomId: 'general', body: 'old room history' });
  const otherMessage = message({ id: 'other-1', roomId: 'random', body: 'newer room history' });
  state = loadedRoom(state, 'company', 'general', [oldMessage]);
  state = loadedRoom(state, 'company', 'random', [otherMessage]);

  // Send from #general, then switch to #random while the send is still pending.
  state = reduce(state,
    { type: 'room_selected', room: 'general' },
    { type: 'draft_changed', workspaceId: 'company', roomId: 'general', value: 'slow send' },
    { type: 'send_started', workspaceId: 'company', roomId: 'general' },
    { type: 'room_selected', room: 'random' },
  );
  const before = state;
  assert.equal(state.selectedRoom, 'random');

  const sent = message({ id: 'sent-1', roomId: 'general', sender: 'RAHAT', body: 'slow send', sentAt: 3000 });
  state = reduce(state,
    { type: 'send_succeeded', workspaceId: 'company', roomId: 'general', message: sent, sentRawBody: 'slow send' },
    { type: 'send_finished', workspaceId: 'company', roomId: 'general' },
  );

  const randomKey = relayRoomKey('company', 'random');
  const generalKey = relayRoomKey('company', 'general');
  assert.equal(state.selectedRoom, 'random');
  // The newer view is untouched: it keeps its own loaded history and phase.
  assert.deepEqual(state.messagesByRoom[randomKey], before.messagesByRoom[randomKey]);
  assert.equal(state.messagesByRoom[randomKey].phase, 'loaded');
  assert.deepEqual(state.messagesByRoom[randomKey].items, [otherMessage]);
  // The finished send landed in its original room only.
  assert.deepEqual(state.messagesByRoom[generalKey].items.map(item => item.id), ['old-1', 'sent-1']);
  assert.equal(state.messagesByRoom[generalKey].phase, 'loaded');
  assert.equal(state.sending[generalKey] ?? false, false);
  assert.equal(state.drafts[generalKey], '');
});

test('a delayed send error appears only in the room that sent it', () => {
  let state = loadedWorkspace('company', ['general', 'random'], 'general');
  state = loadedRoom(state, 'company', 'general', [message()]);
  state = loadedRoom(state, 'company', 'random', [message({ id: 'r-1', roomId: 'random', body: 'random message' })]);

  state = reduce(state,
    { type: 'draft_changed', workspaceId: 'company', roomId: 'general', value: 'will fail' },
    { type: 'send_started', workspaceId: 'company', roomId: 'general' },
    { type: 'room_selected', room: 'random' },
    { type: 'send_failed', workspaceId: 'company', roomId: 'general', error: 'relay offline' },
    { type: 'send_finished', workspaceId: 'company', roomId: 'general' },
  );

  assert.equal(state.selectedRoom, 'random');
  assert.equal(state.sendErrors[relayRoomKey('company', 'general')], 'relay offline');
  assert.equal(state.sendErrors[relayRoomKey('company', 'random')] ?? '', '');
  assert.equal(state.messagesByRoom[relayRoomKey('company', 'random')].phase, 'loaded');
  // The failed draft is preserved for editing or retry.
  assert.equal(state.drafts[relayRoomKey('company', 'general')], 'will fail');

  // Editing the draft clears the error in that room.
  state = reduce(state,
    { type: 'draft_changed', workspaceId: 'company', roomId: 'general', value: 'will retry' },
  );
  assert.equal(state.sendErrors[relayRoomKey('company', 'general')] ?? '', '');
  assert.equal(state.drafts[relayRoomKey('company', 'general')], 'will retry');
});

test('a delayed send finishing after a workspace switch cannot replace the new workspace view', () => {
  let state = loadedWorkspace('company', ['general'], 'general');
  state = loadedRoom(state, 'company', 'general', [message()]);
  state = reduce(state,
    { type: 'draft_changed', workspaceId: 'company', roomId: 'general', value: 'cross-workspace send' },
    { type: 'send_started', workspaceId: 'company', roomId: 'general' },
    // Switch workspace while the send is in flight.
    { type: 'workspace_changed', workspaceId: 'personal' },
    { type: 'rooms_load_started', workspaceId: 'personal' },
    { type: 'rooms_loaded', workspaceId: 'personal', rooms: ['notes'] },
  );
  const personalKey = relayRoomKey('personal', 'notes');
  const personalMessage = message({ id: 'p-1', workspaceId: 'personal', roomId: 'notes', body: 'personal note' });
  state = loadedRoom(state, 'personal', 'notes', [personalMessage]);
  const personalView = state.messagesByRoom[personalKey];

  const sent = message({
    id: 'sent-ws-1', workspaceId: 'company', roomId: 'general', sender: 'RAHAT',
    body: 'cross-workspace send', sentAt: 4000,
  });
  state = reduce(state,
    { type: 'send_succeeded', workspaceId: 'company', roomId: 'general', message: sent, sentRawBody: 'cross-workspace send' },
    { type: 'send_finished', workspaceId: 'company', roomId: 'general' },
  );

  assert.equal(state.workspaceId, 'personal');
  assert.equal(state.selectedRoom, 'notes');
  // The new workspace view was never overwritten by the old workspace's send.
  assert.deepEqual(state.messagesByRoom[personalKey], personalView);
  assert.equal(state.messagesByRoom[personalKey].phase, 'loaded');
  assert.deepEqual(state.messagesByRoom[personalKey].items, [personalMessage]);
  assert.equal(state.sending[personalKey] ?? false, false);
  assert.equal(state.sendErrors[personalKey] ?? '', '');
  assert.deepEqual(
    state.messagesByRoom[relayRoomKey('company', 'general')].items.map(item => item.id),
    ['rel-1-1', 'sent-ws-1'],
  );
});

test('drafts are scoped by workspace and room and survive pending sends', () => {
  let state = loadedWorkspace('company', ['general', 'random'], 'general');
  state = reduce(state,
    { type: 'draft_changed', workspaceId: 'company', roomId: 'general', value: 'general draft' },
    { type: 'room_selected', room: 'random' },
  );
  // Opening another room shows its own empty draft, not the previous room's.
  assert.equal(state.drafts[relayRoomKey('company', 'random')] ?? '', '');
  state = reduce(state,
    { type: 'draft_changed', workspaceId: 'company', roomId: 'random', value: 'random draft' },
    { type: 'workspace_changed', workspaceId: 'personal' },
    { type: 'rooms_load_started', workspaceId: 'personal' },
    { type: 'rooms_loaded', workspaceId: 'personal', rooms: ['notes'] },
  );
  // A switch to another workspace does not carry either draft over.
  assert.equal(state.selectedRoom, 'notes');
  assert.equal(state.drafts[relayRoomKey('personal', 'notes')] ?? '', '');
  state = reduce(state,
    { type: 'draft_changed', workspaceId: 'personal', roomId: 'notes', value: 'private draft' },
    { type: 'workspace_changed', workspaceId: 'company' },
    { type: 'rooms_load_started', workspaceId: 'company' },
    { type: 'rooms_loaded', workspaceId: 'company', rooms: ['general', 'random'] },
  );
  assert.equal(state.selectedRoom, 'general');
  assert.equal(state.drafts[relayRoomKey('company', 'general')], 'general draft');
  assert.equal(state.drafts[relayRoomKey('company', 'random')], 'random draft');
  assert.equal(state.drafts[relayRoomKey('personal', 'notes')], 'private draft');

  // Typing more text while a send is pending is not lost when that send succeeds.
  state = reduce(state,
    { type: 'send_started', workspaceId: 'company', roomId: 'general' },
    { type: 'draft_changed', workspaceId: 'company', roomId: 'general', value: 'general draft + follow-up' },
    { type: 'send_succeeded', workspaceId: 'company', roomId: 'general', message: message({ id: 'sent-draft-1' }), sentRawBody: 'general draft' },
    { type: 'send_finished', workspaceId: 'company', roomId: 'general' },
  );
  assert.equal(state.drafts[relayRoomKey('company', 'general')], 'general draft + follow-up');

  // An unmodified draft is cleared when its send succeeds.
  state = reduce(state,
    { type: 'room_selected', room: 'random' },
    { type: 'send_started', workspaceId: 'company', roomId: 'random' },
    { type: 'send_succeeded', workspaceId: 'company', roomId: 'random', message: message({ id: 'sent-draft-2', roomId: 'random' }), sentRawBody: 'random draft' },
    { type: 'send_finished', workspaceId: 'company', roomId: 'random' },
  );
  assert.equal(state.drafts[relayRoomKey('company', 'random')], '');
  assert.equal(state.drafts[relayRoomKey('company', 'general')], 'general draft + follow-up');
});

test('live messages arriving while history is loading are kept and merged', () => {
  let state = loadedWorkspace('company', ['general'], 'general');
  state = reduce(state, { type: 'history_load_started', workspaceId: 'company', roomId: 'general' });

  // Snapshot was taken before this live message arrived; the response is still pending.
  const liveDuringLoad = message({ id: 'live-1', roomId: 'general', body: 'arrived during load', sentAt: 2000 });
  state = reduce(state, { type: 'live_message', message: liveDuringLoad });
  const generalKey = relayRoomKey('company', 'general');
  assert.equal(state.messagesByRoom[generalKey].phase, 'loading');
  assert.deepEqual(state.messagesByRoom[generalKey].items, [liveDuringLoad]);

  const snapshot = [
    message({ id: 'hist-1', roomId: 'general', body: 'from snapshot', sentAt: 1000 }),
    message({ id: 'hist-2', roomId: 'general', body: 'also from snapshot', sentAt: 1500 }),
  ];
  state = reduce(state, { type: 'history_loaded', workspaceId: 'company', roomId: 'general', messages: snapshot });
  assert.equal(state.messagesByRoom[generalKey].phase, 'loaded');
  assert.deepEqual(
    state.messagesByRoom[generalKey].items.map(item => item.id),
    ['hist-1', 'hist-2', 'live-1'],
  );

  // A live message for a room with no history loaded yet is buffered too.
  const liveNewRoom = message({ id: 'live-2', roomId: 'design', body: 'first in design', sentAt: 3000 });
  state = reduce(state,
    { type: 'live_message', message: liveNewRoom },
    { type: 'room_selected', room: 'design' },
    { type: 'history_load_started', workspaceId: 'company', roomId: 'design' },
  );
  assert.ok(state.roomsByWorkspace.company.rooms.includes('design'));
  assert.deepEqual(state.messagesByRoom[relayRoomKey('company', 'design')].items, [liveNewRoom]);
  state = reduce(state, { type: 'history_loaded', workspaceId: 'company', roomId: 'design', messages: [] });
  assert.deepEqual(state.messagesByRoom[relayRoomKey('company', 'design')].items, [liveNewRoom]);
  assert.equal(state.messagesByRoom[relayRoomKey('company', 'design')].phase, 'loaded');
});

test('room history loading refreshes keep loaded messages visible and do not cross rooms', () => {
  let state = loadedWorkspace('company', ['general', 'random'], 'general');
  const history = [message({ id: 'h-1' })];
  state = loadedRoom(state, 'company', 'general', history);
  state = reduce(state, { type: 'history_load_started', workspaceId: 'company', roomId: 'general' });
  assert.equal(state.messagesByRoom[relayRoomKey('company', 'general')].phase, 'loaded');
  assert.deepEqual(state.messagesByRoom[relayRoomKey('company', 'general')].items, history);

  // A late response for a room the user left lands in that room's cache only.
  state = reduce(state,
    { type: 'room_selected', room: 'random' },
    { type: 'history_load_started', workspaceId: 'company', roomId: 'random' },
  );
  const randomKey = relayRoomKey('company', 'random');
  assert.equal(state.messagesByRoom[randomKey].phase, 'loading');
  state = reduce(state, {
    type: 'history_loaded', workspaceId: 'company', roomId: 'general',
    messages: [message({ id: 'h-2', body: 'late', sentAt: 2000 })],
  });
  assert.equal(state.messagesByRoom[randomKey].phase, 'loading');
  assert.deepEqual(state.messagesByRoom[randomKey].items, []);
  assert.deepEqual(
    state.messagesByRoom[relayRoomKey('company', 'general')].items.map(item => item.id),
    ['h-1', 'h-2'],
  );
});

test('an explicitly opened room is not replaced by a delayed room list response', () => {
  let state = createRelayChatState('company');
  state = reduce(state,
    { type: 'rooms_load_started', workspaceId: 'company' },
  );
  assert.equal(state.roomsByWorkspace.company.status, 'loading');
  // User opens an empty room by ID while relay_list_rooms is still pending.
  state = reduce(state, { type: 'room_opened', workspaceId: 'company', room: 'ops' });
  assert.equal(state.selectedRoom, 'ops');
  assert.deepEqual(state.roomsByWorkspace.company.rooms, ['ops']);

  // Delayed list response without the empty room must keep the opened room selected.
  state = reduce(state, { type: 'rooms_loaded', workspaceId: 'company', rooms: ['general', 'random'] });
  assert.equal(state.selectedRoom, 'ops');
  assert.equal(state.roomsByWorkspace.company.status, 'loaded');
  assert.deepEqual(state.roomsByWorkspace.company.rooms, ['general', 'ops', 'random']);

  // Auto-selection still works when the user has not opened a room.
  let fresh = createRelayChatState('company');
  fresh = reduce(fresh,
    { type: 'rooms_load_started', workspaceId: 'company' },
    { type: 'rooms_loaded', workspaceId: 'company', rooms: ['general', 'random'] },
  );
  assert.equal(fresh.selectedRoom, 'general');

  // A room opened in a workspace that is no longer active is ignored.
  const personal = reduce(fresh,
    { type: 'workspace_changed', workspaceId: 'personal' },
    { type: 'room_opened', workspaceId: 'company', room: 'ops' },
  );
  assert.equal(personal.workspaceId, 'personal');
  assert.equal(personal.selectedRoom, '');
});

test('a live room with no rooms loaded yet still appears and auto-selects', () => {
  let state = createRelayChatState('company');
  state = reduce(state,
    { type: 'rooms_load_started', workspaceId: 'company' },
    { type: 'rooms_loaded', workspaceId: 'company', rooms: [] },
  );
  assert.equal(state.selectedRoom, '');
  const live = message({ id: 'live-first', roomId: 'general', body: 'hello relay', sentAt: 500 });
  state = reduce(state, { type: 'live_message', message: live });
  assert.equal(state.selectedRoom, 'general');
  assert.deepEqual(state.roomsByWorkspace.company.rooms, ['general']);
  assert.deepEqual(state.messagesByRoom[relayRoomKey('company', 'general')].items, [live]);
});

test('room filter and message search are case-insensitive and bounded by whitespace', () => {
  const rooms = ['general', 'ops-alerts', 'Design', 'random'];
  assert.equal(filterRooms(rooms, ''), rooms);
  assert.equal(filterRooms(rooms, '   '), rooms);
  assert.deepEqual(filterRooms(rooms, ' OPS '), ['ops-alerts']);
  assert.deepEqual(filterRooms(rooms, 'a'), ['general', 'ops-alerts', 'random']);
  assert.deepEqual(filterRooms(rooms, 'missing'), []);

  const messages = [
    message({ id: 'm1', body: 'Deploy finished', sender: 'Ada', sentAt: 1000 }),
    message({ id: 'm2', body: 'Review the rollout plan', sender: 'Rafi', sentAt: 2000 }),
    message({ id: 'm3', body: 'All green', sender: 'Ada', sentAt: 3000 }),
  ];
  assert.equal(searchRelayMessages(messages, ''), messages);
  assert.deepEqual(searchRelayMessages(messages, '  DEPLOY ').map((m) => m.id), ['m1']);
  assert.deepEqual(searchRelayMessages(messages, 'rafi').map((m) => m.id), ['m2']);
  assert.deepEqual(searchRelayMessages(messages, 'ada').map((m) => m.id), ['m1', 'm3']);
  assert.deepEqual(searchRelayMessages(messages, 'nope'), []);
});

test('unread badges track background live messages, clear on selection and reset on workspace switch', () => {
  let state = loadedWorkspace('company', ['general', 'ops'], 'general');
  assert.equal(unreadCountFor(state, 'company', 'ops'), 0);

  const fromOps = (id, body) => message({ id, roomId: 'ops', body, sentAt: 1000 + Number(id.split('-').pop()) });
  state = reduce(state,
    { type: 'live_message', message: fromOps('ops-1', 'first') },
    { type: 'live_message', message: fromOps('ops-2', 'second') },
  );
  assert.equal(unreadCountFor(state, 'company', 'ops'), 2);
  assert.equal(unreadCountFor(state, 'company', 'general'), 0);
  assert.equal(unreadCountFor(state, 'personal', 'ops'), 0);

  // A live event in the currently open room does not raise an unread badge.
  state = reduce(state, { type: 'live_message', message: message({ id: 'gen-1', roomId: 'general', sentAt: 2000 }) });
  assert.equal(unreadCountFor(state, 'company', 'general'), 0);
  assert.equal(unreadCountFor(state, 'company', 'ops'), 2);

  state = reduce(state, { type: 'room_selected', room: 'ops' });
  assert.equal(state.selectedRoom, 'ops');
  assert.equal(unreadCountFor(state, 'company', 'ops'), 0);
  assert.deepEqual(state.unreadByWorkspace, {});

  state = reduce(state, { type: 'live_message', message: fromOps('ops-3', 'third') });
  assert.equal(unreadCountFor(state, 'company', 'ops'), 0);
  state = reduce(state, { type: 'live_message', message: message({ id: 'gen-2', roomId: 'general', sentAt: 3000 }) });
  assert.equal(unreadCountFor(state, 'company', 'general'), 1);

  // Other-workspace events stay isolated and badges reset cleanly on switch.
  state = reduce(state, { type: 'live_message', message: message({ id: 'p1', workspaceId: 'personal', roomId: 'notes', sentAt: 3100 }) });
  assert.equal(unreadCountFor(state, 'company', 'personal'), 0);
  assert.equal(unreadCountFor(state, 'personal', 'notes'), 1);
  state = reduce(state, { type: 'workspace_changed', workspaceId: 'personal' });
  assert.deepEqual(state.unreadByWorkspace, {});
  assert.equal(unreadCountFor(state, 'personal', 'notes'), 0);
  assert.equal(unreadCountFor(state, 'company', 'general'), 0);
  assert.equal(state.messagesByRoom[relayRoomKey('company', 'ops')].items.length, 3);
});

test('unread counts cap at RELAY_MAX_UNREAD and explicit clear only touches the target room', () => {
  let state = loadedWorkspace('company', ['general', 'ops'], 'general');
  for (let i = 1; i <= RELAY_MAX_UNREAD + 5; i += 1) {
    state = reduce(state, { type: 'live_message', message: message({ id: `ops-${i}`, roomId: 'ops', sentAt: i }) });
  }
  assert.equal(unreadCountFor(state, 'company', 'ops'), RELAY_MAX_UNREAD);
  state = reduce(state, { type: 'live_message', message: message({ id: 'gen-1', roomId: 'general', sentAt: 2000 }) });
  assert.equal(unreadCountFor(state, 'company', 'general'), 0);

  const unchanged = reduce(state, { type: 'unread_cleared', workspaceId: 'company', room: 'missing' });
  assert.equal(unchanged, state);
  state = reduce(state, { type: 'unread_cleared', workspaceId: 'company', room: 'ops' });
  assert.equal(unreadCountFor(state, 'company', 'ops'), 0);
  assert.deepEqual(state.unreadByWorkspace, {});
});
