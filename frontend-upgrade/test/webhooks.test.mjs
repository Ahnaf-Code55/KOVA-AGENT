import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WEBHOOK_DEFAULT_PORT,
  WEBHOOK_MAX_SECRET_BYTES,
  formatWebhookPayload,
  formatWebhookTime,
  isWebhookEventRecord,
  isWebhookServerStatus,
  mergeWebhookEvents,
  parseWebhookEventList,
  parseWebhookPortInput,
  parseWebhookSecretNames,
  parseWebhookServerStatus,
  webhookDateTime,
  webhookHookIdFromSecret,
  webhookPayloadPreview,
  webhookSecretNameForHook,
  webhookSecretValidationError,
} from '../src/webhooks.ts';

const status = { running: true, port: 47821, url: 'http://127.0.0.1:47821', eventCount: 2 };
const event = {
  id: 'wh-1-1',
  hookId: 'smoke-test',
  receivedAt: 1700000000000,
  payload: { ok: true, nested: { value: 1 } },
};

test('webhook server status guard and parser validate the response shape', () => {
  assert.equal(isWebhookServerStatus(status), true);
  assert.equal(isWebhookServerStatus({ ...status, running: false, port: 5000, eventCount: 0 }), true);
  assert.equal(isWebhookServerStatus({ ...status, port: 80 }), false);
  assert.equal(isWebhookServerStatus({ ...status, port: 70000 }), false);
  assert.equal(isWebhookServerStatus({ ...status, port: 47821.5 }), false);
  assert.equal(isWebhookServerStatus({ ...status, url: '  ' }), false);
  assert.equal(isWebhookServerStatus({ ...status, eventCount: -1 }), false);
  assert.equal(isWebhookServerStatus({ ...status, running: 'yes' }), false);
  assert.equal(isWebhookServerStatus(null), false);
  assert.equal(isWebhookServerStatus([]), false);

  const parsed = parseWebhookServerStatus(status);
  assert.deepEqual(parsed, status);
  assert.notEqual(parsed, status);
  assert.throws(() => parseWebhookServerStatus({ ...status, port: 80 }), /malformed webhook server status/);
});

test('webhook event guard and list parser reject malformed or mixed arrays', () => {
  assert.equal(isWebhookEventRecord(event), true);
  assert.equal(isWebhookEventRecord({ ...event, payload: null }), true);
  assert.equal(isWebhookEventRecord({ ...event, payload: 'text' }), true);
  assert.equal(isWebhookEventRecord({ ...event, id: '' }), false);
  assert.equal(isWebhookEventRecord({ ...event, hookId: 'bad hook id' }), false);
  assert.equal(isWebhookEventRecord({ ...event, hookId: 'x'.repeat(129) }), false);
  assert.equal(isWebhookEventRecord({ ...event, receivedAt: Number.NaN }), false);
  assert.equal(isWebhookEventRecord({ ...event, receivedAt: -1 }), false);
  const missingPayload = { ...event };
  delete missingPayload.payload;
  assert.equal(isWebhookEventRecord(missingPayload), false);
  assert.equal(isWebhookEventRecord(null), false);

  const parsed = parseWebhookEventList([event]);
  assert.deepEqual(parsed, [event]);
  assert.notEqual(parsed[0], event);
  assert.deepEqual(parseWebhookEventList([]), []);
  assert.throws(() => parseWebhookEventList([event, { ...event, hookId: 'bad id' }]), /malformed webhook event list/);
  assert.throws(() => parseWebhookEventList([event, null]), /malformed webhook event list/);
  assert.throws(() => parseWebhookEventList({ events: [event] }), /malformed webhook event list/);
});

test('webhook secret metadata parsing keeps only configured webhook_* names', () => {
  const meta = [
    { name: 'webhook_smoke-test', present: true, updatedAt: 2 },
    { name: 'webhook_ci', present: false, updatedAt: 3 },
    { name: 'webhook_ci', present: true, updatedAt: 4 },
    { name: 'webhook_alpha', present: true, updatedAt: 5 },
    { name: 'openai_api_key', present: true, updatedAt: 6 },
  ];
  assert.deepEqual(parseWebhookSecretNames(meta), ['webhook_alpha', 'webhook_ci', 'webhook_smoke-test']);
  assert.deepEqual(parseWebhookSecretNames([]), []);
  assert.throws(() => parseWebhookSecretNames(null), /malformed secret list/);
  assert.throws(() => parseWebhookSecretNames([{ name: '', present: true }]), /malformed secret list/);
  assert.throws(() => parseWebhookSecretNames([{ name: 'webhook_x', present: 'yes' }]), /malformed secret list/);

  assert.equal(webhookSecretNameForHook('smoke-test'), 'webhook_smoke-test');
  assert.equal(webhookHookIdFromSecret('webhook_smoke-test'), 'smoke-test');
  assert.equal(webhookHookIdFromSecret('openai_api_key'), null);
  assert.equal(webhookHookIdFromSecret('webhook_bad id'), null);
  assert.equal(webhookHookIdFromSecret('webhook_'), null);
});

test('webhook secret validation mirrors Vault and hook id limits without echoing values', () => {
  assert.equal(webhookSecretValidationError('', 'secret'), 'Enter a hook ID.');
  assert.match(webhookSecretValidationError('bad id', 'secret'), /Hook IDs must be 1-128/);
  assert.match(webhookSecretValidationError('x'.repeat(129), 'secret'), /Hook IDs must be 1-128/);
  assert.equal(webhookSecretValidationError('smoke-test', ''), 'Enter a secret value.');
  assert.match(
    webhookSecretValidationError('smoke-test', 'x'.repeat(WEBHOOK_MAX_SECRET_BYTES + 1)),
    /16384 bytes or fewer/,
  );
  assert.equal(webhookSecretValidationError('smoke-test', 'x'.repeat(WEBHOOK_MAX_SECRET_BYTES)), '');
  assert.equal(webhookSecretValidationError(' smoke-test ', 's3cret'), '');
});

test('webhook port input accepts blank default and valid ports, rejects invalid ones', () => {
  assert.deepEqual(parseWebhookPortInput(''), { port: null, error: '' });
  assert.deepEqual(parseWebhookPortInput('   '), { port: null, error: '' });
  assert.deepEqual(parseWebhookPortInput('47821'), { port: 47821, error: '' });
  assert.equal(parseWebhookPortInput(String(WEBHOOK_DEFAULT_PORT)).port, WEBHOOK_DEFAULT_PORT);
  assert.deepEqual(parseWebhookPortInput('1024'), { port: 1024, error: '' });
  assert.deepEqual(parseWebhookPortInput('65535'), { port: 65535, error: '' });
  for (const invalid of ['1023', '65536', '0', '-1', '12.5', '47821x', 'abc']) {
    const result = parseWebhookPortInput(invalid);
    assert.equal(result.port, null, invalid);
    assert.match(result.error, /1024 and 65535/, invalid);
  }
});

test('mergeWebhookEvents deduplicates, orders newest first and caps history', () => {
  const older = { ...event, id: 'wh-1-1', receivedAt: 1000 };
  const newer = { ...event, id: 'wh-2-2', receivedAt: 3000 };
  const middle = { ...event, id: 'wh-1-2', receivedAt: 2000 };
  assert.deepEqual(
    mergeWebhookEvents([older, middle], [newer]).map((item) => item.id),
    ['wh-2-2', 'wh-1-2', 'wh-1-1'],
  );
  const replaced = { ...older, payload: { replaced: true } };
  const deduped = mergeWebhookEvents([older], [replaced]);
  assert.equal(deduped.length, 1);
  assert.deepEqual(deduped[0].payload, { replaced: true });
  assert.deepEqual(mergeWebhookEvents([older, middle, newer], [], 2).map((item) => item.id), ['wh-2-2', 'wh-1-2']);
  assert.deepEqual(mergeWebhookEvents([], [older, newer], 0), []);
  const tieA = { ...event, id: 'wh-b', receivedAt: 5000 };
  const tieB = { ...event, id: 'wh-a', receivedAt: 5000 };
  assert.deepEqual(mergeWebhookEvents([tieA], [tieB]).map((item) => item.id), ['wh-b', 'wh-a']);
});

test('webhook payload and time formatters stay readable for edge cases', () => {
  assert.match(formatWebhookPayload({ a: 1 }), /"a": 1/);
  assert.equal(formatWebhookPayload(null), 'null');
  assert.equal(formatWebhookPayload('text'), '"text"');
  assert.equal(formatWebhookPayload(1n), 'Unable to display payload.');
  assert.equal(formatWebhookTime(Number.NaN), 'Unknown time');
  assert.equal(webhookDateTime(Number.NaN), undefined);
  assert.equal(webhookDateTime(1000), new Date(1000).toISOString());
  assert.equal(webhookPayloadPreview({ a: 1 }), '{"a":1}');
  assert.equal(webhookPayloadPreview({ text: 'a\n b' }), '{"text":"a\\n b"}');
  assert.match(webhookPayloadPreview({ long: 'x'.repeat(200) }, 24), /^.{23}…$/);
});
