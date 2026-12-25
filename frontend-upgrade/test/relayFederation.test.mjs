import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatSafetyNumber,
  isEncryptedEnvelope,
  trustBadgeLabel,
} from '../src/relayFederation.ts';

test('formatSafetyNumber formats 64-hex SHA-256 fingerprint and rejects malformed input', () => {
  const hex = 'a1b2c3d4'.repeat(8);
  const formatted = formatSafetyNumber(hex);
  assert.ok(formatted && formatted.split(' ').length === 16);
  assert.equal(formatSafetyNumber('not-a-digest'), null);
});

test('isEncryptedEnvelope accepts valid opaque envelope and rejects plaintext/key fields', () => {
  const ok = {
    workspaceId: 'company',
    roomId: 'general',
    keyId: 'k-2026-12',
    nonce: 'nonce-1234567890',
    ciphertext: 'b64:ciphertextpayload==',
    sentAt: 1735000000000,
  };
  assert.equal(isEncryptedEnvelope(ok), true);
  assert.equal(isEncryptedEnvelope({ ...ok, body: 'plaintext' }), false);
  assert.equal(isEncryptedEnvelope({ ...ok, ciphertext: 'sk-leak-value' }), false);
  assert.equal(isEncryptedEnvelope({ ...ok, nonce: 'short' }), false);
  assert.equal(trustBadgeLabel('verified'), 'Verified peer');
});
