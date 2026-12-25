/** Frontend chat-flow helpers for encrypted relay envelopes (Issue #250, §21.7). */

import { isEncryptedEnvelope } from './relayFederation.ts';
import type { EncryptedEnvelope } from './relayFederation.ts';

export const RELAY_E2E_DEFAULT_KEY_ID = 'k-default';
export const RELAY_ENVELOPE_LIMIT = 200;
export const RELAY_ENVELOPE_PLAINTEXT_MAX_BYTES = 48 * 1024;

export type EnvelopeEntryStatus = 'pending' | 'ready' | 'error';

export type EnvelopeEntry = {
  envelope: EncryptedEnvelope;
  status: EnvelopeEntryStatus;
  plaintext?: string;
  error?: string;
};

export type EnvelopeForwardResult = {
  accepted: boolean;
  workspaceId: string;
  roomId: string;
  keyId: string;
  sentAt: number;
  nonceCacheSize: number;
  clientRequestsInWindow: number;
};

export type DecryptedEnvelope = {
  workspaceId: string;
  roomId: string;
  keyId: string;
  sentAt: number;
  plaintext: string;
  nonceCacheSize: number;
  clientRequestsInWindow: number;
};

export type EnvelopeScope = {
  workspaceId: string;
  roomId: string;
  keyId?: string;
};

export function envelopeId(envelope: EncryptedEnvelope): string {
  return `${envelope.workspaceId}:${envelope.roomId}:${envelope.keyId}:${envelope.nonce}`;
}

export function belongsToEnvelopeScope(envelope: unknown, scope: EnvelopeScope): envelope is EncryptedEnvelope {
  return isEncryptedEnvelope(envelope) &&
    envelope.workspaceId === scope.workspaceId &&
    envelope.roomId === scope.roomId &&
    (scope.keyId === undefined || envelope.keyId === scope.keyId);
}

/** Validates, scopes, deduplicates (by nonce) and orders envelopes chronologically. */
export function parseEnvelopeList(value: unknown, scope: EnvelopeScope, limit = RELAY_ENVELOPE_LIMIT): EncryptedEnvelope[] {
  if (!Array.isArray(value)) throw new Error('The backend returned a malformed encrypted envelope list.');
  const byId = new Map<string, EncryptedEnvelope>();
  for (const item of value) {
    if (!belongsToEnvelopeScope(item, scope)) continue;
    byId.set(envelopeId(item), item);
  }
  const sorted = [...byId.values()].sort((a, b) => a.sentAt - b.sentAt || envelopeId(a).localeCompare(envelopeId(b)));
  const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.min(RELAY_ENVELOPE_LIMIT, Math.floor(limit))) : RELAY_ENVELOPE_LIMIT;
  return sorted.length > safeLimit ? sorted.slice(sorted.length - safeLimit) : sorted;
}

export function parseEnvelopeEntries(value: unknown, scope: EnvelopeScope): EnvelopeEntry[] {
  return parseEnvelopeList(value, scope).map(envelope => ({ envelope, status: 'pending' as const }));
}

function sortEntries(entries: EnvelopeEntry[]): EnvelopeEntry[] {
  return entries.sort((a, b) => a.envelope.sentAt - b.envelope.sentAt || envelopeId(a.envelope).localeCompare(envelopeId(b.envelope)));
}

/** Inserts a pending entry unless that envelope is already known, preserving ready/error state. */
export function addEnvelopeEntry(entries: EnvelopeEntry[], envelope: EncryptedEnvelope, limit = RELAY_ENVELOPE_LIMIT): EnvelopeEntry[] {
  if (!isEncryptedEnvelope(envelope)) return entries;
  const id = envelopeId(envelope);
  if (entries.some(entry => envelopeId(entry.envelope) === id)) return entries;
  const next = [...entries, { envelope, status: 'pending' as const }];
  const sorted = sortEntries(next);
  const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(RELAY_ENVELOPE_LIMIT, Math.floor(limit))) : RELAY_ENVELOPE_LIMIT;
  return sorted.length > safeLimit ? sorted.slice(sorted.length - safeLimit) : sorted;
}

/** Replaces or inserts one envelope entry while keeping nonce deduplication. */
export function upsertEnvelopeEntry(
  entries: EnvelopeEntry[],
  envelope: EncryptedEnvelope,
  patch: { status: EnvelopeEntryStatus; plaintext?: string; error?: string },
): EnvelopeEntry[] {
  const id = envelopeId(envelope);
  const next: EnvelopeEntry = {
    envelope,
    status: patch.status,
    ...(patch.plaintext !== undefined ? { plaintext: patch.plaintext } : {}),
    ...(patch.error !== undefined ? { error: patch.error } : {}),
  };
  const index = entries.findIndex(entry => envelopeId(entry.envelope) === id);
  if (index === -1) return sortEntries([...entries, next]);
  const copy = [...entries];
  copy[index] = next;
  return sortEntries(copy);
}

export function validateEncryptedPlaintext(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('Write a message before sending.');
  const value = raw.trim();
  if (!value) throw new Error('Write a message before sending.');
  if (value.includes('\0')) throw new Error('Encrypted messages must not contain NUL.');
  if (new TextEncoder().encode(value).length > RELAY_ENVELOPE_PLAINTEXT_MAX_BYTES) {
    throw new Error('Encrypted messages must be 48 KB or smaller.');
  }
  return value;
}

export function isEnvelopeForwardResult(value: unknown): value is EnvelopeForwardResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record.accepted === 'boolean' &&
    typeof record.workspaceId === 'string' &&
    typeof record.roomId === 'string' &&
    typeof record.keyId === 'string' &&
    typeof record.sentAt === 'number' && Number.isFinite(record.sentAt) &&
    typeof record.nonceCacheSize === 'number' && Number.isFinite(record.nonceCacheSize) &&
    typeof record.clientRequestsInWindow === 'number' && Number.isFinite(record.clientRequestsInWindow);
}

export function parseEnvelopeForwardResult(value: unknown, expected: EncryptedEnvelope): EnvelopeForwardResult {
  if (
    !isEnvelopeForwardResult(value) ||
    value.workspaceId !== expected.workspaceId ||
    value.roomId !== expected.roomId ||
    value.keyId !== expected.keyId ||
    value.sentAt !== expected.sentAt
  ) {
    throw new Error('The relay returned a malformed envelope receipt.');
  }
  if (!value.accepted) throw new Error('The relay did not accept the encrypted envelope.');
  return value;
}

export function parseDecryptedEnvelope(value: unknown, expected?: EncryptedEnvelope): DecryptedEnvelope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The backend returned a malformed decrypted envelope.');
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.workspaceId !== 'string' ||
    typeof record.roomId !== 'string' ||
    typeof record.keyId !== 'string' ||
    typeof record.sentAt !== 'number' || !Number.isFinite(record.sentAt) ||
    typeof record.plaintext !== 'string' ||
    typeof record.nonceCacheSize !== 'number' || !Number.isFinite(record.nonceCacheSize) ||
    typeof record.clientRequestsInWindow !== 'number' || !Number.isFinite(record.clientRequestsInWindow)
  ) {
    throw new Error('The backend returned a malformed decrypted envelope.');
  }
  if (expected && (
    record.workspaceId !== expected.workspaceId ||
    record.roomId !== expected.roomId ||
    record.keyId !== expected.keyId ||
    record.sentAt !== expected.sentAt
  )) {
    throw new Error('Decrypted envelope metadata does not match the received envelope.');
  }
  return {
    workspaceId: record.workspaceId,
    roomId: record.roomId,
    keyId: record.keyId,
    sentAt: record.sentAt,
    plaintext: record.plaintext,
    nonceCacheSize: record.nonceCacheSize,
    clientRequestsInWindow: record.clientRequestsInWindow,
  };
}

export function buildEncryptArgs(workspaceId: string, roomId: string, keyId: string, plaintext: string) {
  return { workspaceId, roomId, keyId, plaintext };
}
