import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RELAY_ENVELOPE_LIMIT,
  RELAY_ENVELOPE_PLAINTEXT_MAX_BYTES,
  addEnvelopeEntry,
  belongsToEnvelopeScope,
  buildEncryptArgs,
  envelopeId,
  parseDecryptedEnvelope,
  parseEnvelopeEntries,
  parseEnvelopeForwardResult,
  parseEnvelopeList,
  upsertEnvelopeEntry,
  validateEncryptedPlaintext,
} from '../src/relayEnvelopeFlow.ts';

const envelope = (overrides = {}) => ({
  workspaceId: 'company',
  roomId: 'general',
  keyId: 'k-default',
  nonce: 'a'.repeat(24),
  ciphertext: 'opaque-ciphertext',
  sentAt: 1700000000000,
  ...overrides,
});

const scope = { workspaceId: 'company', roomId: 'general', keyId: 'k-default' };

test('envelope scope filtering rejects other workspaces, rooms and keys', () => {
  assert.equal(belongsToEnvelopeScope(envelope(), scope), true);
  assert.equal(belongsToEnvelopeScope(envelope({ roomId: 'other' }), scope), false);
  assert.equal(belongsToEnvelopeScope(envelope({ keyId: 'k-other' }), scope), false);
  assert.equal(belongsToEnvelopeScope(envelope({ plaintext: 'leak' }), scope), false);
  assert.equal(belongsToEnvelopeScope(null, scope), false);
});

test('envelope list parsing dedupes by nonce, sorts and caps to 200', () => {
  const list = [
    envelope({ nonce: 'n'.repeat(24), sentAt: 20 }),
    envelope({ nonce: 'a'.repeat(24), sentAt: 10 }),
    envelope({ nonce: 'n'.repeat(24), sentAt: 20, ciphertext: 'duplicate-nonce' }),
    envelope({ workspaceId: 'personal', nonce: 'p'.repeat(24), sentAt: 5 }),
    envelope({ roomId: 'other', nonce: 'r'.repeat(24), sentAt: 6 }),
  ];
  const parsed = parseEnvelopeList(list, scope);
  assert.deepEqual(parsed.map(item => item.nonce[0]), ['a', 'n']);
  assert.equal(parsed[1].ciphertext, 'duplicate-nonce');
  assert.throws(() => parseEnvelopeList('nope', scope), /malformed encrypted envelope list/);
  const many = Array.from({ length: RELAY_ENVELOPE_LIMIT + 5 }, (_, index) => envelope({
    nonce: `n${String(index).padStart(23, '0')}`,
    sentAt: index,
  }));
  const capped = parseEnvelopeList(many, scope);
  assert.equal(capped.length, RELAY_ENVELOPE_LIMIT);
  assert.equal(capped[0].sentAt, 5);
  assert.equal(capped[199].sentAt, 204);
  assert.equal(parseEnvelopeEntries([envelope()], scope)[0].status, 'pending');
});

test('envelope entry updates preserve status and deduplicate live echoes', () => {
  const first = envelope();
  let entries = addEnvelopeEntry([], first);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].status, 'pending');
  entries = upsertEnvelopeEntry(entries, first, { status: 'ready', plaintext: 'hello' });
  assert.equal(entries[0].status, 'ready');
  assert.equal(entries[0].plaintext, 'hello');
  assert.equal(addEnvelopeEntry(entries, first), entries);
  const second = envelope({ nonce: 'b'.repeat(24), sentAt: first.sentAt + 1 });
  entries = addEnvelopeEntry(entries, second);
  entries = upsertEnvelopeEntry(entries, second, { status: 'error', error: 'wrong key' });
  assert.equal(entries[1].status, 'error');
  assert.equal(entries[1].error, 'wrong key');
  assert.equal(entries.some(entry => entry.status === 'ready' && entry.plaintext === 'hello'), true);
  assert.equal(envelopeId(first), `company:general:k-default:${first.nonce}`);
});

test('plaintext bounds and encrypt args match the backend contract', () => {
  assert.equal(validateEncryptedPlaintext('  secret note  '), 'secret note');
  assert.throws(() => validateEncryptedPlaintext('   '), /Write a message/);
  assert.throws(() => validateEncryptedPlaintext('bad\0text'), /NUL/);
  assert.throws(() => validateEncryptedPlaintext('a'.repeat(RELAY_ENVELOPE_PLAINTEXT_MAX_BYTES + 1)), /48 KB/);
  assert.deepEqual(buildEncryptArgs('company', 'general', 'k-default', 'hi'), {
    workspaceId: 'company', roomId: 'general', keyId: 'k-default', plaintext: 'hi',
  });
});

test('forward receipts and decrypted envelope metadata must match the sent envelope', () => {
  const sent = envelope();
  const receipt = {
    accepted: true, workspaceId: 'company', roomId: 'general', keyId: 'k-default',
    sentAt: sent.sentAt, nonceCacheSize: 1, clientRequestsInWindow: 1,
  };
  assert.deepEqual(parseEnvelopeForwardResult(receipt, sent), receipt);
  assert.throws(() => parseEnvelopeForwardResult({ ...receipt, accepted: false }, sent), /did not accept/);
  assert.throws(() => parseEnvelopeForwardResult({ ...receipt, roomId: 'other' }, sent), /malformed envelope receipt/);
  const decrypted = {
    workspaceId: 'company', roomId: 'general', keyId: 'k-default', sentAt: sent.sentAt,
    plaintext: 'hello', nonceCacheSize: 1, clientRequestsInWindow: 1,
  };
  assert.deepEqual(parseDecryptedEnvelope(decrypted, sent), decrypted);
  assert.throws(() => parseDecryptedEnvelope({ ...decrypted, roomId: 'other' }, sent), /does not match/);
  assert.throws(() => parseDecryptedEnvelope({ ...decrypted, plaintext: 4 }, sent), /malformed decrypted envelope/);
  assert.throws(() => parseDecryptedEnvelope({ ...decrypted, nonceCacheSize: '1' }, sent), /malformed decrypted envelope/);
});
