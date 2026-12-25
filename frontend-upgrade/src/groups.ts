import { isValidRoomId } from './relayChat.ts';

export type GroupMember = { id: string; name: string; kind: 'person' | 'agent' };
export type Group = { id: string; roomId?: string; name: string; members: GroupMember[]; messages: string[] };
export const GROUP_PREFIX = 'group-';

export function isGroupMember(value: unknown): value is GroupMember {
  if (!value || typeof value !== 'object') return false;
  const member = value as Record<string, unknown>;
  return typeof member.id === 'string' && !!member.id && typeof member.name === 'string' &&
    !!member.name.trim() && (member.kind === 'person' || member.kind === 'agent');
}

export function parseGroups(raw: string | null): Group[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is Group => !!item && typeof item === 'object' &&
      typeof item.id === 'string' && isValidRoomId(item.id) && item.id.startsWith(GROUP_PREFIX) &&
      typeof item.name === 'string' && !!item.name.trim() && item.name.length <= 64 &&
      Array.isArray(item.members) && item.members.every(isGroupMember) &&
      Array.isArray(item.messages) && item.messages.every((message: unknown) => typeof message === 'string'));
  } catch { return []; }
}

export function parseSharedGroup(value: unknown, workspaceId: string, directory: GroupMember[]): Group {
  if (!value || typeof value !== 'object') throw new Error('Invalid shared group.');
  const group = value as Record<string, unknown>;
  if (group.workspaceId !== workspaceId || typeof group.id !== 'string' || !isValidRoomId(group.id) ||
    typeof group.roomId !== 'string' || !isValidRoomId(group.roomId) ||
    typeof group.name !== 'string' || !group.name.trim() || !Array.isArray(group.members) || group.members.length > 64) {
    throw new Error('Invalid shared group.');
  }
  const members: GroupMember[] = group.members.map((value: unknown) => {
    if (!value || typeof value !== 'object') throw new Error('Invalid group member.');
    const { id, kind } = value as Record<string, unknown>;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_.@-]{1,96}$/.test(id) || (kind !== 'person' && kind !== 'agent')) {
      throw new Error('Invalid group member.');
    }
    return directory.find(member => member.id === id && member.kind === kind) ?? { id, kind, name: id };
  });
  return { id: group.id, roomId: group.roomId, name: group.name, members, messages: [] };
}
