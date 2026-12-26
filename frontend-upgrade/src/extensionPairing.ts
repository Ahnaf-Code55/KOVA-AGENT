export type ExtensionBridgeStatus = {
  connected: boolean;
  lastPollMs: number | null;
};

export function parseExtensionBridgeStatus(value: unknown): ExtensionBridgeStatus {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Extension bridge returned a malformed status.');
  }
  const record = value as Record<string, unknown>;
  if (typeof record.connected !== 'boolean') {
    throw new Error('Extension bridge returned a malformed status.');
  }
  const lastPollMs =
    typeof record.lastPollMs === 'number' && Number.isFinite(record.lastPollMs) && record.lastPollMs >= 0
      ? record.lastPollMs
      : null;
  return { connected: record.connected, lastPollMs };
}

/**
 * Formats the loopback daemon URL and the in-memory bearer token for pasting
 * into KOVA WORK Companion. Kept as a plain function so the token is only used
 * inside the copy click handler and never stored in the DOM.
 */
export function formatExtensionPairing(daemonUrl: string, token: string): string {
  const url = daemonUrl.trim().replace(/\/+$/, '');
  const bearer = token.trim();
  if (!url || !bearer) throw new Error('Start the daemon to create an extension pairing.');
  return JSON.stringify({ daemonUrl: url, token: bearer });
}
