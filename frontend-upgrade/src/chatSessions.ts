import { safeGetItem, safeSetItem, type SafeStorage } from './storage.ts';

export interface ChatSessionItem {
  id: string;
  title: string;
  draft: string;
  createdAt: number;
}

export const MAX_CHAT_SESSIONS = 20;
const MAX_TITLE_LENGTH = 44;
const MAX_DRAFT_LENGTH = 8192;
const CONTROL_RE = /[\u0000-\u001f\u007f]/g;

function storageKey(scope: string): string {
  const safeScope = scope.trim().slice(0, 64) || 'default';
  return `kova-chat-sessions-${safeScope}`;
}

export function sessionTitleFromPrompt(text: string): string {
  const firstLine = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.replace(CONTROL_RE, '').replace(/\s+/g, ' ').trim())
    .find(Boolean) ?? '';
  if (!firstLine) return 'Untitled session';
  return firstLine.length > MAX_TITLE_LENGTH
    ? `${firstLine.slice(0, MAX_TITLE_LENGTH - 1).trimEnd()}…`
    : firstLine;
}

function isValidSession(value: unknown): value is ChatSessionItem {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.id === 'string' &&
    item.id.length > 0 &&
    item.id.length <= 128 &&
    typeof item.title === 'string' &&
    item.title.length > 0 &&
    item.title.length <= MAX_TITLE_LENGTH + 4 &&
    typeof item.draft === 'string' &&
    item.draft.length <= MAX_DRAFT_LENGTH &&
    typeof item.createdAt === 'number' &&
    Number.isFinite(item.createdAt)
  );
}

export function loadChatSessions(scope: string, storage?: SafeStorage | null): ChatSessionItem[] {
  const raw = safeGetItem(storageKey(scope), storage);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidSession).slice(0, MAX_CHAT_SESSIONS);
  } catch {
    return [];
  }
}

export function saveChatSessions(scope: string, sessions: ChatSessionItem[], storage?: SafeStorage | null): boolean {
  try {
    return safeSetItem(storageKey(scope), JSON.stringify(sessions.slice(0, MAX_CHAT_SESSIONS)), storage);
  } catch {
    return false;
  }
}

export function prependChatSession(
  sessions: ChatSessionItem[],
  text: string,
  now: number = Date.now(),
): { sessions: ChatSessionItem[]; created: ChatSessionItem } | null {
  const draft = text.trim().slice(0, MAX_DRAFT_LENGTH);
  if (!draft) return null;
  const id = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? `sess-${crypto.randomUUID()}`
    : `sess-${now}-${Math.random().toString(36).slice(2, 8)}`;
  const created: ChatSessionItem = {
    id,
    title: sessionTitleFromPrompt(draft),
    draft,
    createdAt: now,
  };
  return {
    created,
    sessions: [created, ...sessions.filter(item => item.draft !== draft)].slice(0, MAX_CHAT_SESSIONS),
  };
}

export function removeChatSession(sessions: ChatSessionItem[], id: string): ChatSessionItem[] {
  return sessions.filter(item => item.id !== id);
}
