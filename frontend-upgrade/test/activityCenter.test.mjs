import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTIVITY_MAX_ITEMS,
  countUnreadActivities,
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
