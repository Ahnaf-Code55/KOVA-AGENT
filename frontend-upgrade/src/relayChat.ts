export type RelayStatus = {
  running: boolean;
  host: string;
  port: number;
  url: string;
  authEnabled: boolean;
  rooms: number;
  totalMessages: number;
};

export type RelayMessage = {
  id: string;
  workspaceId?: string;
  roomId: string;
  sender: string;
  body: string;
  sentAt: number;
};

export const RELAY_MAX_BODY = 8192;
export const RELAY_MAX_SENDER = 64;
export const RELAY_MAX_MESSAGES = 200;
export const RELAY_ROOM_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** Mirrors the backend `valid_room_id` rule so bad IDs fail fast in the UI. */
export function isValidRoomId(value: string): boolean {
  return RELAY_ROOM_PATTERN.test(value);
}

export function isRelayMessage(value: unknown): value is RelayMessage {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return typeof item.id === 'string' && item.id.length > 0 &&
    typeof item.roomId === 'string' && isValidRoomId(item.roomId) &&
    typeof item.sender === 'string' &&
    typeof item.body === 'string' &&
    typeof item.sentAt === 'number' && Number.isFinite(item.sentAt) &&
    (item.workspaceId === undefined || typeof item.workspaceId === 'string');
}

/** A live event is only accepted when it explicitly belongs to the active workspace. */
export function belongsToWorkspace(message: RelayMessage, workspaceId: string): boolean {
  return message.workspaceId === workspaceId;
}

/** Older persisted payloads may omit workspaceId; scoped backend queries make them safe. */
export function isRoomMessage(message: RelayMessage, workspaceId: string, roomId: string): boolean {
  return message.roomId === roomId &&
    (message.workspaceId === undefined || message.workspaceId === workspaceId);
}

export function isRelayStatus(value: unknown): value is RelayStatus {
  if (!value || typeof value !== 'object') return false;
  const status = value as Record<string, unknown>;
  return typeof status.running === 'boolean' &&
    typeof status.host === 'string' &&
    typeof status.port === 'number' &&
    typeof status.url === 'string' &&
    typeof status.authEnabled === 'boolean' &&
    typeof status.rooms === 'number' &&
    typeof status.totalMessages === 'number';
}

/** Deduplicates by id (live event + send response can race) and keeps chronological order. */
export function mergeRelayMessages(
  current: RelayMessage[],
  incoming: RelayMessage[],
  limit = RELAY_MAX_MESSAGES,
): RelayMessage[] {
  const byId = new Map<string, RelayMessage>();
  for (const message of current) byId.set(message.id, message);
  for (const message of incoming) byId.set(message.id, message);
  const merged = [...byId.values()].sort((a, b) => a.sentAt - b.sentAt || a.id.localeCompare(b.id));
  return merged.length > limit ? merged.slice(merged.length - limit) : merged;
}

export function formatRelayTime(ms: number): string {
  const value = new Date(ms);
  return Number.isNaN(value.getTime()) ? 'Unknown time' : value.toLocaleString();
}

export function relayDateTime(ms: number): string | undefined {
  const value = new Date(ms);
  return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
}
