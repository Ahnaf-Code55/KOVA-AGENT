import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTIVITY_ANNOUNCEMENT_MAX_CHARS,
  ACTIVITY_DETAIL_MAX_CHARS,
  ACTIVITY_ERROR_MAX_CHARS,
  ACTIVITY_MAX_ITEMS,
  ACTIVITY_TITLE_MAX_CHARS,
  buildActivityAnnouncement,
  countUnreadActivities,
  formatActivityError,
  mapActivityBatch,
  mapEventToActivity,
  mergeActivityItems,
} from '../src/activityCenterLogic.ts';

test('activity mapper classifies breaker, budget, and relay events with safe routing', () => {
  const breaker = mapEventToActivity({ id: 1, seq: 1, ts: 1000, kind: 'breaker_tripped', actor: 'governor', payload: { reason: 'loop' } });
  assert.equal(breaker.severity, 'critical');
  assert.equal(breaker.source, 'governor');
  assert.equal(breaker.targetScreen, 'Governor');

  const budget = mapEventToActivity({ id: 2, seq: 2, ts: 2000, kind: 'usage_alert', actor: 'agent-1', payload: { severity: 'warn', reason: 'spike' } });
  assert.equal(budget.severity, 'warn');
  assert.equal(budget.source, 'budget');
  assert.equal(budget.targetScreen, 'Governor');

  const relay = mapEventToActivity({ id: 3, seq: 3, ts: 3000, kind: 'relay_message', actor: 'relay', payload: {} });
  assert.equal(relay.source, 'relay');
  assert.equal(relay.targetScreen, 'Relay chat');
});

test('mergeActivityItems deduplicates by seq, caps at 50, and tracks unread count', () => {
  const batch = Array.from({ length: 65 }, (_, i) => mapEventToActivity({
    id: i + 1, seq: i + 1, ts: 1000 + i, kind: 'task_started', actor: 'runner', payload: {},
  }));
  const merged = mergeActivityItems([], batch);
  assert.equal(merged.length, ACTIVITY_MAX_ITEMS);
  assert.equal(merged[0].seq, 65);
  assert.equal(countUnreadActivities(merged, 60), 5);
  const deduped = mergeActivityItems(merged, [batch[64]]);
  assert.equal(deduped.length, ACTIVITY_MAX_ITEMS);
});

test('activity mapper strips angle brackets, control chars, and enforces length caps', () => {
  const nasty = mapEventToActivity({
    id: 9,
    seq: 9,
    ts: 5000,
    kind: '<script>breaker_tripped\u0007',
    actor: 'agent\u0000x',
    payload: { reason: '<b>boom</b>\u001b' + 'z'.repeat(250) },
  });
  assert.ok(!nasty.title.includes('<') && !nasty.title.includes('>'));
  assert.ok(!nasty.detail.includes('<') && !nasty.detail.includes('>'));
  assert.ok(!/[\u0000-\u001f\u007f]/.test(nasty.title + nasty.detail));
  assert.ok(nasty.detail.length <= 140);
  assert.equal(mapEventToActivity({ seq: -1, ts: 1 }), null);
  assert.equal(mapEventToActivity({ seq: 1, ts: Number.NaN }), null);
});

test('activity sanitizer removes format/bidi chars and caps unicode without splitting pairs', () => {
  const item = mapEventToActivity({
    seq: 4,
    ts: 6000,
    kind: 'relay_message',
    actor: 'agent\u202e\u200bname',
    payload: { reason: '\u202e' + '😀'.repeat(200) + '\u0000' },
  });
  assert.ok(item);
  assert.ok(!/[\p{Cc}\p{Cf}]/u.test(item.title + item.detail));
  assert.equal(Array.from(item.title).length <= ACTIVITY_TITLE_MAX_CHARS, true);
  assert.equal(Array.from(item.detail).length <= ACTIVITY_DETAIL_MAX_CHARS, true);
  // No lone surrogates from splitting a surrogate pair.
  assert.equal(
    Array.from(item.detail).every(ch => !(ch.length === 1 && /[\uD800-\uDFFF]/.test(ch))),
    true,
  );
  assert.ok(item.detail.endsWith('…'));
});

test('activity mapper rejects invalid timestamps and sequence values', () => {
  assert.equal(mapEventToActivity({ seq: 1, ts: 1e300 }), null);
  assert.equal(mapEventToActivity({ seq: 1.5, ts: 1000 }), null);
  assert.equal(mapEventToActivity({ seq: 1, ts: -Infinity }), null);
  const fallback = mapEventToActivity({ seq: 1, ts: 1000 });
  assert.ok(fallback);
  assert.equal(fallback.title, 'event');
  assert.equal(fallback.detail, 'system');
});

test('mapActivityBatch bounds oversized payloads to the newest mapped items', () => {
  const raw = Array.from({ length: 500 }, (_, i) => ({
    seq: i,
    ts: 1000 + i,
    kind: i === 499 ? 'breaker_tripped' : 'task_started',
    actor: 'runner',
    payload: { reason: `r${i}` },
  }));
  raw.splice(10, 0, null, { seq: -5, ts: 10 }, { seq: 5, ts: 'bad' });
  const mapped = mapActivityBatch(raw, ACTIVITY_MAX_ITEMS);
  assert.equal(mapped.length, ACTIVITY_MAX_ITEMS);
  assert.equal(mapped[0].seq, 499);
  assert.equal(mapped[0].severity, 'critical');
  assert.equal(mapped[mapped.length - 1].seq, 450);
  assert.deepEqual(mapActivityBatch('not-an-array'), []);
  assert.deepEqual(mapActivityBatch(raw, 0), []);
});

test('activity announcements are bounded, descriptive, and sanitized', () => {
  assert.equal(buildActivityAnnouncement([]), '');
  const single = mapEventToActivity({
    seq: 10, ts: 1000, kind: 'breaker_tripped', actor: 'governor', payload: { reason: 'loop detected' },
  });
  const text = buildActivityAnnouncement([single]);
  assert.match(text, /New critical governor activity: breaker tripped\. loop detected/);
  const many = Array.from({ length: 8 }, (_, i) => mapEventToActivity({
    seq: 20 + i, ts: 2000 + i, kind: 'relay_message', actor: 'relay', payload: { reason: 'x'.repeat(500) },
  }));
  const announcement = buildActivityAnnouncement(many);
  assert.match(announcement, /^8 new activity items\. Latest: relay message/);
  assert.equal(Array.from(announcement).length <= ACTIVITY_ANNOUNCEMENT_MAX_CHARS, true);
  assert.ok(!announcement.includes('<'));
});

test('activity errors are sanitized and bounded before rendering', () => {
  assert.equal(formatActivityError(''), 'Unable to load recent activity.');
  assert.equal(formatActivityError(undefined), 'Unable to load recent activity.');
  const error = formatActivityError(new Error('<img src=x onerror=alert(1)>' + 'e'.repeat(500)));
  assert.ok(!error.includes('<') && !error.includes('>'));
  assert.equal(Array.from(error).length <= ACTIVITY_ERROR_MAX_CHARS, true);
});
