import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHECKPOINT_LABEL_MAX_CHARS,
  CHECKPOINT_LIST_LIMIT,
  DIAGNOSTICS_BUCKET_LIMIT,
  DIAGNOSTICS_HARNESS_LIMIT,
  DIAGNOSTICS_ROW_LIMIT,
  EVAL_HISTORY_LIMIT,
  GOVERNOR_REFLECTION_LIMIT,
  capList,
  detailPreview,
  parseCheckpointList,
  truncateText,
} from '../src/stressLimits.ts';
import {
  RELAY_MAX_MESSAGES,
  filterRooms,
  mergeRelayMessages,
  searchRelayMessages,
} from '../src/relayChat.ts';

test('stress caps match the bounded display limits', () => {
  assert.equal(EVAL_HISTORY_LIMIT, 50);
  assert.equal(GOVERNOR_REFLECTION_LIMIT, 25);
  assert.equal(DIAGNOSTICS_ROW_LIMIT, 100);
  assert.equal(DIAGNOSTICS_BUCKET_LIMIT, 50);
  assert.equal(DIAGNOSTICS_HARNESS_LIMIT, 100);
  assert.equal(CHECKPOINT_LIST_LIMIT, 100);
  assert.equal(RELAY_MAX_MESSAGES, 200);
});

test('capList bounds arrays and reports hidden totals without mutating input', () => {
  const input = Array.from({ length: 500 }, (_, i) => i);
  const bounded = capList(input, 100);
  assert.equal(bounded.items.length, 100);
  assert.equal(bounded.total, 500);
  assert.equal(bounded.hidden, 400);
  assert.equal(bounded.truncated, true);
  assert.deepEqual(input.slice(0, 3), [0, 1, 2]);

  const full = capList([1, 2], 100);
  assert.equal(full.truncated, false);
  assert.equal(full.items, full.items);
  assert.deepEqual(full.items, [1, 2]);
  assert.deepEqual(capList([1, 2, 3], 0), { items: [], total: 3, hidden: 3, truncated: true });
  assert.deepEqual(capList([1, 2], Number.NaN), { items: [], total: 2, hidden: 2, truncated: true });
  assert.deepEqual(capList(null, 10), { items: [], total: 0, hidden: 0, truncated: false });
});

test('truncateText preserves unicode surrogate pairs and detail previews stay bounded', () => {
  assert.equal(truncateText('hello', 10), 'hello');
  assert.equal(truncateText('hello world', 8), 'hello w…');
  assert.equal(truncateText('😀😀😀😀', 3), '😀😀…');
  assert.equal(truncateText('abc', 0), '');
  assert.equal(truncateText(42, 5), '');

  const huge = { lines: Array.from({ length: 200 }, (_, i) => `line-${i} ${'x'.repeat(50)}`) };
  const preview = detailPreview(huge, 4000);
  assert.equal(preview.truncated, true);
  assert.ok(preview.text.length <= 4000);
  assert.match(preview.text, /…$/);
  assert.deepEqual(detailPreview({ ok: true }, 4000), { text: '{\n  "ok": true\n}', truncated: false });
  const cyclic = {};
  cyclic.self = cyclic;
  assert.deepEqual(detailPreview(cyclic, 4000), { text: '[unserializable detail]', truncated: false });
});

test('checkpoint list parsing validates records and truncates oversized labels', () => {
  const longLabel = 'x'.repeat(CHECKPOINT_LABEL_MAX_CHARS + 50);
  const parsed = parseCheckpointList([
    { id: 'cp-1', commit: 'abc', label: longLabel, createdAt: 1000 },
    { id: '', commit: 'bad', label: 'bad', createdAt: 1000 },
    { id: 'cp-2', commit: 'def', label: 'ok', createdAt: Number.NaN },
    { id: 'cp-3', commit: 'ghi', label: 'ok', createdAt: 2000 },
    null,
  ]);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].label.length, CHECKPOINT_LABEL_MAX_CHARS);
  assert.match(parsed[0].label, /…$/);
  assert.deepEqual(parsed[1], { id: 'cp-3', commit: 'ghi', label: 'ok', createdAt: 2000 });
  assert.throws(() => parseCheckpointList({}), /malformed checkpoint list/i);
});

test('500 seeded relay messages stay capped and searchable well under 500ms', () => {
  const seeded = Array.from({ length: 500 }, (_, i) => ({
    id: `stress-${i}`,
    workspaceId: 'stress-ws',
    roomId: 'stress-room',
    sender: `agent-${i % 10}`,
    body: `stress message ${i}: scheduler relay checkpoint reason=${i % 7 === 0 ? 'timeout' : 'ok'}`,
    sentAt: 10_000 + i * 1000,
  }));
  const start = performance.now();
  const capped = mergeRelayMessages([], seeded);
  const matches = searchRelayMessages(capped, 'timeout');
  const rooms = Array.from({ length: 64 }, (_, i) => `stress-room-${i}`);
  const filteredRooms = filterRooms(rooms, 'room-5');
  const elapsed = performance.now() - start;
  assert.equal(capped.length, RELAY_MAX_MESSAGES);
  assert.equal(capped[0].id, 'stress-300');
  assert.ok(matches.length > 0 && matches.every(item => item.body.includes('timeout')));
  assert.ok(filteredRooms.length > 0 && filteredRooms.every(room => room.includes('room-5')));
  assert.ok(elapsed < 500, `stress helper pass took ${elapsed.toFixed(1)}ms`);
});
