export const COMMS_CHANNELS = ['internal', 'email', 'whatsapp', 'slack'] as const;
export type CommsChannel = (typeof COMMS_CHANNELS)[number];

export type PersonRecord = {
  workspaceId: string;
  id: string;
  name: string;
  role: string;
  email: string;
  channel: string;
  updatedAt: number;
};

export type MessageRecord = {
  id: string;
  workspaceId: string;
  personId: string;
  channel: string;
  direction: string;
  body: string;
  deliveryStatus: string;
  createdAt: number;
};

export const COMMS_MAX_BODY = 16 * 1024;
const COMMS_ID_PATTERN = /^[A-Za-z0-9_.@-]{1,96}$/;

/** Mirrors the backend `valid_id` rule used by comms commands. */
export function isValidCommsId(value: unknown): value is string {
  return typeof value === 'string' && COMMS_ID_PATTERN.test(value);
}

export function isCommsChannel(value: unknown): value is CommsChannel {
  return typeof value === 'string' && (COMMS_CHANNELS as readonly string[]).includes(value);
}

export function isPersonRecord(value: unknown): value is PersonRecord {
  if (!value || typeof value !== 'object') return false;
  const person = value as Record<string, unknown>;
  return isValidCommsId(person.workspaceId) &&
    isValidCommsId(person.id) &&
    typeof person.name === 'string' &&
    person.name.trim().length > 0 &&
    typeof person.role === 'string' &&
    typeof person.email === 'string' &&
    isCommsChannel(person.channel) &&
    typeof person.updatedAt === 'number' &&
    Number.isFinite(person.updatedAt);
}

export function isMessageRecord(value: unknown): value is MessageRecord {
  if (!value || typeof value !== 'object') return false;
  const message = value as Record<string, unknown>;
  return typeof message.id === 'string' &&
    message.id.length > 0 &&
    isValidCommsId(message.workspaceId) &&
    isValidCommsId(message.personId) &&
    isCommsChannel(message.channel) &&
    (message.direction === 'inbound' || message.direction === 'outbound') &&
    typeof message.body === 'string' &&
    typeof message.deliveryStatus === 'string' &&
    typeof message.createdAt === 'number' &&
    Number.isFinite(message.createdAt);
}

export function personInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function formatCommsTime(ms: number): string {
  const value = new Date(ms);
  return Number.isNaN(value.getTime()) ? 'Unknown time' : value.toLocaleString();
}

export function channelLabel(channel: string): string {
  if (channel === 'internal') return 'Internal';
  if (channel === 'email') return 'Email';
  if (channel === 'whatsapp') return 'WhatsApp';
  if (channel === 'slack') return 'Slack';
  return channel || 'Unknown';
}

export function deliveryLabel(status: string): string {
  if (status === 'sent') return 'Sent';
  if (status === 'queued') return 'Queued';
  if (status === 'failed') return 'Failed';
  return status || 'Unknown';
}

export function messageUtf8Bytes(body: string): number {
  return new TextEncoder().encode(body).length;
}

/** Stable client-side contact ID matching the backend's allowed ID characters. */
export function contactIdFromName(name: string, existingIds: Iterable<string> = []): string {
  const used = new Set(existingIds);
  let base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  if (!base) base = 'contact';
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    const tail = `-${suffix++}`;
    candidate = `${base.slice(0, 96 - tail.length)}${tail}`;
  }
  return candidate;
}

/** Deduplicate by id, keep chronological order, and cap retained history. */
export function mergePersonMessages(
  current: MessageRecord[],
  incoming: MessageRecord[],
  limit = 200,
): MessageRecord[] {
  const byId = new Map<string, MessageRecord>();
  for (const message of current) byId.set(message.id, message);
  for (const message of incoming) byId.set(message.id, message);
  const merged = [...byId.values()].sort(
    (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
  );
  return merged.length > limit ? merged.slice(merged.length - limit) : merged;
}
