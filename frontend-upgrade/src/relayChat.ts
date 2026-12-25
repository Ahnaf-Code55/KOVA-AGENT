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
export const RELAY_MAX_UNREAD = 999;
export const RELAY_ROOM_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** Case-insensitive room filter; blank queries keep the original order. */
export function filterRooms(rooms: string[], query: string): string[] {
  const term = query.trim().toLowerCase();
  return term ? rooms.filter((room) => room.toLowerCase().includes(term)) : rooms;
}

/** Case-insensitive search over message bodies and senders in one room. */
export function searchRelayMessages(messages: RelayMessage[], query: string): RelayMessage[] {
  const term = query.trim().toLowerCase();
  return term
    ? messages.filter((message) =>
      message.body.toLowerCase().includes(term) || message.sender.toLowerCase().includes(term))
    : messages;
}

/** Unread badge count for a room in the active workspace. */
export function unreadCountFor(
  state: RelayChatState,
  workspaceId: string | null,
  room: string,
): number {
  return workspaceId ? state.unreadByWorkspace[workspaceId]?.[room] ?? 0 : 0;
}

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

/** Stable cache key: workspace and room IDs cannot contain `:`. */
export function relayRoomKey(workspaceId: string, roomId: string): string {
  return `${workspaceId}:${roomId}`;
}

export type RelayHistoryPhase = 'idle' | 'loading' | 'loaded' | 'error';
export type RelayRoomMessages = {
  items: RelayMessage[];
  phase: RelayHistoryPhase;
  error: string;
};
export type RelayWorkspaceRooms = {
  rooms: string[];
  status: 'idle' | 'loading' | 'loaded' | 'error';
  error: string;
};

/**
 * Chat state is keyed by workspace and room, so a delayed response for a room the
 * user already left can only update that room's cache, never the active view.
 */
export type RelayChatState = {
  workspaceId: string | null;
  selectedRoom: string;
  roomsByWorkspace: Record<string, RelayWorkspaceRooms>;
  messagesByRoom: Record<string, RelayRoomMessages>;
  drafts: Record<string, string>;
  sendErrors: Record<string, string>;
  sending: Record<string, boolean>;
  unreadByWorkspace: Record<string, Record<string, number>>;
};

export type RelayChatAction =
  | { type: 'workspace_changed'; workspaceId: string | null }
  | { type: 'rooms_load_started'; workspaceId: string }
  | { type: 'rooms_loaded'; workspaceId: string; rooms: string[] }
  | { type: 'rooms_load_failed'; workspaceId: string; error: string }
  | { type: 'room_selected'; room: string }
  | { type: 'room_opened'; workspaceId: string; room: string }
  | { type: 'history_load_started'; workspaceId: string; roomId: string }
  | { type: 'history_loaded'; workspaceId: string; roomId: string; messages: RelayMessage[] }
  | { type: 'history_load_failed'; workspaceId: string; roomId: string; error: string }
  | { type: 'live_message'; message: RelayMessage }
  | { type: 'draft_changed'; workspaceId: string; roomId: string; value: string }
  | { type: 'send_error_cleared'; workspaceId: string; roomId: string }
  | { type: 'send_started'; workspaceId: string; roomId: string }
  | { type: 'send_succeeded'; workspaceId: string; roomId: string; message: RelayMessage; sentRawBody: string }
  | { type: 'send_failed'; workspaceId: string; roomId: string; error: string }
  | { type: 'send_finished'; workspaceId: string; roomId: string }
  | { type: 'draft_cleared_if_unchanged'; workspaceId: string; roomId: string; sentRawBody: string }
  | { type: 'unread_cleared'; workspaceId: string; room: string };

export function createRelayChatState(workspaceId: string | null): RelayChatState {
  return {
    workspaceId,
    selectedRoom: '',
    roomsByWorkspace: {},
    messagesByRoom: {},
    drafts: {},
    sendErrors: {},
    sending: {},
    unreadByWorkspace: {},
  };
}

function emptyRoomMessages(): RelayRoomMessages {
  return { items: [], phase: 'idle', error: '' };
}

function addRoom(rooms: string[], roomId: string): string[] {
  return rooms.includes(roomId) ? rooms : [...rooms, roomId].sort();
}

function clearUnread(
  unreadByWorkspace: Record<string, Record<string, number>>,
  workspaceId: string,
  room: string,
): Record<string, Record<string, number>> {
  const workspaceUnread = unreadByWorkspace[workspaceId];
  if (!workspaceUnread || !(room in workspaceUnread)) return unreadByWorkspace;
  const nextRoom = { ...workspaceUnread };
  delete nextRoom[room];
  const next = { ...unreadByWorkspace };
  if (Object.keys(nextRoom).length) next[workspaceId] = nextRoom;
  else delete next[workspaceId];
  return next;
}

function incrementUnread(
  unreadByWorkspace: Record<string, Record<string, number>>,
  workspaceId: string,
  room: string,
): Record<string, Record<string, number>> {
  const current = unreadByWorkspace[workspaceId]?.[room] ?? 0;
  return {
    ...unreadByWorkspace,
    [workspaceId]: {
      ...unreadByWorkspace[workspaceId],
      [room]: Math.min(RELAY_MAX_UNREAD, current + 1),
    },
  };
}

export function relayChatReducer(state: RelayChatState, action: RelayChatAction): RelayChatState {
  switch (action.type) {
    case 'workspace_changed':
      if (state.workspaceId === action.workspaceId) return state;
      // Drafts and room caches stay keyed by workspace, so switching never leaks them.
      // Unread badges are view state and reset cleanly on workspace switch.
      return { ...state, workspaceId: action.workspaceId, selectedRoom: '', unreadByWorkspace: {} };

    case 'rooms_load_started': {
      const existing = state.roomsByWorkspace[action.workspaceId];
      return {
        ...state,
        roomsByWorkspace: {
          ...state.roomsByWorkspace,
          [action.workspaceId]: {
            rooms: existing?.rooms ?? [],
            // Keep an already loaded list visible while a refresh is in flight.
            status: existing?.status === 'loaded' ? 'loaded' : 'loading',
            error: '',
          },
        },
      };
    }

    case 'rooms_loaded': {
      const existing = state.roomsByWorkspace[action.workspaceId];
      const merged = [...new Set([...(existing?.rooms ?? []), ...action.rooms.filter(isValidRoomId)])].sort();
      const roomsByWorkspace = {
        ...state.roomsByWorkspace,
        [action.workspaceId]: { rooms: merged, status: 'loaded' as const, error: '' },
      };
      // Only auto-pick when nothing is selected yet; an explicit room opened while
      // the list was loading must never be replaced by the first returned room.
      const selectedRoom = action.workspaceId === state.workspaceId && !state.selectedRoom
        ? merged[0] ?? ''
        : state.selectedRoom;
      return { ...state, roomsByWorkspace, selectedRoom };
    }

    case 'rooms_load_failed': {
      const existing = state.roomsByWorkspace[action.workspaceId];
      return {
        ...state,
        roomsByWorkspace: {
          ...state.roomsByWorkspace,
          [action.workspaceId]: { rooms: existing?.rooms ?? [], status: 'error', error: action.error },
        },
      };
    }

    case 'room_selected': {
      const unreadByWorkspace = state.workspaceId
        ? clearUnread(state.unreadByWorkspace, state.workspaceId, action.room)
        : state.unreadByWorkspace;
      return action.room === state.selectedRoom && unreadByWorkspace === state.unreadByWorkspace
        ? state
        : { ...state, selectedRoom: action.room, unreadByWorkspace };
    }

    case 'room_opened': {
      if (action.workspaceId !== state.workspaceId) return state;
      const workspaceRooms = state.roomsByWorkspace[action.workspaceId];
      return {
        ...state,
        selectedRoom: action.room,
        unreadByWorkspace: clearUnread(state.unreadByWorkspace, action.workspaceId, action.room),
        roomsByWorkspace: {
          ...state.roomsByWorkspace,
          [action.workspaceId]: {
            rooms: addRoom(workspaceRooms?.rooms ?? [], action.room),
            status: workspaceRooms?.status ?? 'idle',
            error: workspaceRooms?.error ?? '',
          },
        },
      };
    }

    case 'history_load_started': {
      const key = relayRoomKey(action.workspaceId, action.roomId);
      const existing = state.messagesByRoom[key] ?? emptyRoomMessages();
      return {
        ...state,
        messagesByRoom: {
          ...state.messagesByRoom,
          [key]: {
            ...existing,
            // Keep already loaded history visible while a refresh is in flight.
            phase: existing.phase === 'loaded' ? 'loaded' : 'loading',
            error: '',
          },
        },
      };
    }

    case 'history_loaded': {
      const key = relayRoomKey(action.workspaceId, action.roomId);
      const existing = state.messagesByRoom[key] ?? emptyRoomMessages();
      const fetched = action.messages.filter(message => isRoomMessage(message, action.workspaceId, action.roomId));
      return {
        ...state,
        messagesByRoom: {
          ...state.messagesByRoom,
          // Anything already buffered for this room (live events, send echoes) wins over the snapshot.
          [key]: { items: mergeRelayMessages(existing.items, fetched), phase: 'loaded', error: '' },
        },
      };
    }

    case 'history_load_failed': {
      const key = relayRoomKey(action.workspaceId, action.roomId);
      const existing = state.messagesByRoom[key] ?? emptyRoomMessages();
      return {
        ...state,
        messagesByRoom: {
          ...state.messagesByRoom,
          [key]: { ...existing, phase: 'error', error: action.error },
        },
      };
    }

    case 'live_message': {
      const workspaceId = action.message.workspaceId;
      if (!workspaceId) return state;
      const key = relayRoomKey(workspaceId, action.message.roomId);
      const existing = state.messagesByRoom[key] ?? emptyRoomMessages();
      const messagesByRoom = {
        ...state.messagesByRoom,
        [key]: { ...existing, items: mergeRelayMessages(existing.items, [action.message]) },
      };
      const workspaceRooms = state.roomsByWorkspace[workspaceId];
      const roomsByWorkspace = {
        ...state.roomsByWorkspace,
        [workspaceId]: {
          rooms: addRoom(workspaceRooms?.rooms ?? [], action.message.roomId),
          status: workspaceRooms?.status ?? 'idle',
          error: workspaceRooms?.error ?? '',
        },
      };
      const autoSelect = workspaceId === state.workspaceId && !state.selectedRoom;
      const isOpen = workspaceId === state.workspaceId &&
        (autoSelect || action.message.roomId === state.selectedRoom);
      return {
        ...state,
        messagesByRoom,
        roomsByWorkspace,
        selectedRoom: autoSelect ? action.message.roomId : state.selectedRoom,
        unreadByWorkspace: isOpen
          ? clearUnread(state.unreadByWorkspace, workspaceId, action.message.roomId)
          : incrementUnread(state.unreadByWorkspace, workspaceId, action.message.roomId),
      };
    }

    case 'draft_changed': {
      const key = relayRoomKey(action.workspaceId, action.roomId);
      const drafts = { ...state.drafts, [key]: action.value };
      let sendErrors = state.sendErrors;
      if (sendErrors[key]) {
        sendErrors = { ...sendErrors };
        delete sendErrors[key];
      }
      return { ...state, drafts, sendErrors };
    }

    case 'send_error_cleared': {
      const key = relayRoomKey(action.workspaceId, action.roomId);
      if (!state.sendErrors[key]) return state;
      const sendErrors = { ...state.sendErrors };
      delete sendErrors[key];
      return { ...state, sendErrors };
    }

    case 'send_started': {
      const key = relayRoomKey(action.workspaceId, action.roomId);
      return {
        ...state,
        sending: { ...state.sending, [key]: true },
        sendErrors: { ...state.sendErrors, [key]: '' },
      };
    }

    case 'send_succeeded': {
      const key = relayRoomKey(action.workspaceId, action.roomId);
      const existing = state.messagesByRoom[key] ?? emptyRoomMessages();
      const confirmed = isRoomMessage(action.message, action.workspaceId, action.roomId) ? [action.message] : [];
      const messagesByRoom = {
        ...state.messagesByRoom,
        [key]: {
          ...existing,
          items: mergeRelayMessages(existing.items, confirmed),
          phase: existing.phase === 'loading' || existing.phase === 'loaded' ? existing.phase : 'loaded',
        },
      };
      let roomsByWorkspace = state.roomsByWorkspace;
      const workspaceRooms = roomsByWorkspace[action.workspaceId];
      if (workspaceRooms) {
        roomsByWorkspace = {
          ...roomsByWorkspace,
          [action.workspaceId]: { ...workspaceRooms, rooms: addRoom(workspaceRooms.rooms, action.roomId) },
        };
      }
      const drafts = { ...state.drafts };
      // Only clear the draft that was actually sent; text typed while the send was
      // pending (or in another room) is preserved.
      if ((drafts[key] ?? '') === action.sentRawBody) drafts[key] = '';
      return { ...state, messagesByRoom, roomsByWorkspace, drafts };
    }

    case 'send_failed': {
      const key = relayRoomKey(action.workspaceId, action.roomId);
      return { ...state, sendErrors: { ...state.sendErrors, [key]: action.error } };
    }

    case 'send_finished': {
      const key = relayRoomKey(action.workspaceId, action.roomId);
      if (!state.sending[key]) return state;
      const sending = { ...state.sending };
      delete sending[key];
      return { ...state, sending };
    }

    case 'draft_cleared_if_unchanged': {
      const key = relayRoomKey(action.workspaceId, action.roomId);
      // Encrypted sends bypass send_succeeded; clear only when the draft is still the text sent.
      if ((state.drafts[key] ?? '') !== action.sentRawBody) return state;
      const drafts = { ...state.drafts };
      delete drafts[key];
      return { ...state, drafts };
    }

    case 'unread_cleared': {
      const unreadByWorkspace = clearUnread(state.unreadByWorkspace, action.workspaceId, action.room);
      return unreadByWorkspace === state.unreadByWorkspace ? state : { ...state, unreadByWorkspace };
    }

    default:
      return state;
  }
}
