export type PeerTrustState = 'verified' | 'unverified' | 'pending';

export type EncryptedEnvelope = {
  workspaceId: string;
  roomId: string;
  keyId: string;
  nonce: string;
  ciphertext: string;
  sentAt: number;
};

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const HEX_64_RE = /^[0-9a-fA-F]{64}$/;
const PRIVATE_MARKERS = ['BEGIN PRIVATE KEY', 'BEGIN OPENSSH', 'sk-', 'ghp_', 'gho_', 'AKIA'];

/**
 * Formats a SHA-256 hex fingerprint into 16 grouped 4-char blocks for
 * out-of-band peer safety-number verification (#102). Never handles raw keys.
 */
export function formatSafetyNumber(hexDigest: string): string | null {
  const clean = hexDigest.trim().replaceAll(':', '').replaceAll(' ', '');
  if (!HEX_64_RE.test(clean)) return null;
  const groups: string[] = [];
  for (let i = 0; i < 64; i += 4) {
    groups.push(clean.slice(i, i + 4).toUpperCase());
  }
  return groups.join(' ');
}

/** Validates an opaque encrypted relay envelope and blocks plaintext/key fields. */
export function isEncryptedEnvelope(value: unknown): value is EncryptedEnvelope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const e = value as Record<string, unknown>;
  const allowed = new Set(['workspaceId', 'roomId', 'keyId', 'nonce', 'ciphertext', 'sentAt']);
  if (!Object.keys(e).every(k => allowed.has(k))) return false;
  if (
    typeof e.workspaceId !== 'string' || !ID_RE.test(e.workspaceId) ||
    typeof e.roomId !== 'string' || !ID_RE.test(e.roomId) ||
    typeof e.keyId !== 'string' || !ID_RE.test(e.keyId) ||
    typeof e.nonce !== 'string' || e.nonce.trim().length < 12 || e.nonce.length > 128 ||
    typeof e.ciphertext !== 'string' || e.ciphertext.trim().length === 0 || e.ciphertext.length > 65_536 ||
    typeof e.sentAt !== 'number' || !Number.isFinite(e.sentAt) || e.sentAt < 0
  ) {
    return false;
  }
  const combined = `${e.keyId} ${e.nonce} ${e.ciphertext}`;
  if (PRIVATE_MARKERS.some(m => combined.includes(m))) return false;
  return true;
}

export function trustBadgeLabel(state: PeerTrustState): string {
  switch (state) {
    case 'verified':
      return 'Verified peer';
    case 'pending':
      return 'Awaiting verification';
    case 'unverified':
    default:
      return 'Unverified peer';
  }
}
