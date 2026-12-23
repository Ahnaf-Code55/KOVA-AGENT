export const WEBHOOK_DEFAULT_PORT = 47821;
export const WEBHOOK_MAX_EVENTS = 100;
export const WEBHOOK_MAX_SECRET_BYTES = 16384;
export const WEBHOOK_SECRET_PREFIX = 'webhook_';
export const WEBHOOK_HOOK_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export type WebhookServerStatus = {
  running: boolean;
  port: number;
  url: string;
  eventCount: number;
};

export type WebhookEventRecord = {
  id: string;
  hookId: string;
  receivedAt: number;
  payload: unknown;
};

export type WebhookSecretMeta = {
  name: string;
  present: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function isValidWebhookHookId(value: string): boolean {
  return WEBHOOK_HOOK_ID_PATTERN.test(value);
}

export function isWebhookServerStatus(value: unknown): value is WebhookServerStatus {
  if (!isRecord(value)) return false;
  return typeof value.running === 'boolean' &&
    typeof value.port === 'number' &&
    Number.isInteger(value.port) &&
    value.port >= 1024 &&
    value.port <= 65535 &&
    typeof value.url === 'string' &&
    value.url.trim().length > 0 &&
    typeof value.eventCount === 'number' &&
    Number.isInteger(value.eventCount) &&
    value.eventCount >= 0;
}

export function isWebhookEventRecord(value: unknown): value is WebhookEventRecord {
  if (!isRecord(value)) return false;
  return typeof value.id === 'string' &&
    value.id.trim().length > 0 &&
    typeof value.hookId === 'string' &&
    isValidWebhookHookId(value.hookId) &&
    typeof value.receivedAt === 'number' &&
    Number.isFinite(value.receivedAt) &&
    value.receivedAt >= 0 &&
    Object.prototype.hasOwnProperty.call(value, 'payload');
}

export function parseWebhookServerStatus(value: unknown): WebhookServerStatus {
  if (!isWebhookServerStatus(value)) {
    throw new Error('The backend returned a malformed webhook server status.');
  }
  return {
    running: value.running,
    port: value.port,
    url: value.url,
    eventCount: value.eventCount,
  };
}

export function parseWebhookEventList(value: unknown): WebhookEventRecord[] {
  if (!Array.isArray(value) || !value.every(isWebhookEventRecord)) {
    throw new Error('The backend returned a malformed webhook event list.');
  }
  return value.map((event) => ({
    id: event.id,
    hookId: event.hookId,
    receivedAt: event.receivedAt,
    payload: event.payload,
  }));
}

function parseSecretMeta(value: unknown): WebhookSecretMeta | null {
  if (!isRecord(value)) return null;
  if (typeof value.name !== 'string' || value.name.trim().length === 0) return null;
  if (typeof value.present !== 'boolean') return null;
  return { name: value.name, present: value.present };
}

/** Keeps only configured `webhook_*` Vault names; secret values never reach the renderer. */
export function parseWebhookSecretNames(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new Error('The backend returned a malformed secret list.');
  }
  const secrets: WebhookSecretMeta[] = [];
  for (const item of value) {
    const meta = parseSecretMeta(item);
    if (!meta) throw new Error('The backend returned a malformed secret list.');
    if (meta.present && meta.name.startsWith(WEBHOOK_SECRET_PREFIX)) secrets.push(meta);
  }
  return [...new Set(secrets.map((secret) => secret.name))].sort();
}

export function webhookSecretNameForHook(hookId: string): string {
  return `${WEBHOOK_SECRET_PREFIX}${hookId}`;
}

export function webhookHookIdFromSecret(secretName: string): string | null {
  if (!secretName.startsWith(WEBHOOK_SECRET_PREFIX)) return null;
  const hookId = secretName.slice(WEBHOOK_SECRET_PREFIX.length);
  return isValidWebhookHookId(hookId) ? hookId : null;
}

export function webhookSecretValidationError(hookId: string, secret: string): string {
  const id = hookId.trim();
  if (!id) return 'Enter a hook ID.';
  if (!isValidWebhookHookId(id)) {
    return 'Hook IDs must be 1-128 characters using letters, numbers, hyphens or underscores.';
  }
  if (!secret) return 'Enter a secret value.';
  if (new TextEncoder().encode(secret).length > WEBHOOK_MAX_SECRET_BYTES) {
    return `Secret value must be ${WEBHOOK_MAX_SECRET_BYTES} bytes or fewer.`;
  }
  return '';
}

export function parseWebhookPortInput(input: string): { port: number | null; error: string } {
  const trimmed = input.trim();
  if (!trimmed) return { port: null, error: '' };
  if (!/^\d+$/.test(trimmed)) {
    return { port: null, error: 'Port must be a whole number between 1024 and 65535.' };
  }
  const port = Number(trimmed);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    return { port: null, error: 'Port must be a whole number between 1024 and 65535.' };
  }
  return { port, error: '' };
}

/** Newest first, deduplicated by event id, capped at the backend's in-memory buffer size. */
export function mergeWebhookEvents(
  current: WebhookEventRecord[],
  incoming: WebhookEventRecord[],
  limit = WEBHOOK_MAX_EVENTS,
): WebhookEventRecord[] {
  const byId = new Map<string, WebhookEventRecord>();
  for (const event of current) byId.set(event.id, event);
  for (const event of incoming) byId.set(event.id, event);
  const merged = [...byId.values()].sort(
    (a, b) => b.receivedAt - a.receivedAt || b.id.localeCompare(a.id),
  );
  return merged.slice(0, Math.max(0, limit));
}

export function formatWebhookTime(ms: number): string {
  const value = new Date(ms);
  return Number.isNaN(value.getTime()) ? 'Unknown time' : value.toLocaleString();
}

export function webhookDateTime(ms: number): string | undefined {
  const value = new Date(ms);
  return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
}

export function formatWebhookPayload(payload: unknown): string {
  try {
    const text = JSON.stringify(payload, null, 2);
    return text === undefined ? String(payload) : text;
  } catch {
    return 'Unable to display payload.';
  }
}

export function webhookPayloadPreview(payload: unknown, maxLength = 88): string {
  let text: string;
  try {
    const compact = JSON.stringify(payload);
    text = compact === undefined ? String(payload) : compact;
  } catch {
    return 'Unavailable payload';
  }
  const singleLine = text.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= maxLength) return singleLine;
  return `${singleLine.slice(0, Math.max(0, maxLength - 1))}…`;
}
