import { isPersonRecord, type PersonRecord } from './comms.ts';
import { safeGetItem, safeSetItem } from './storage.ts';

export function readPreviewContacts(workspace: string, initial: PersonRecord[]): PersonRecord[] {
  try {
    const raw = safeGetItem('kova-preview-contacts:' + workspace);
    if (!raw) return initial;
    const records: unknown = JSON.parse(raw);
    return Array.isArray(records) ? records.filter(isPersonRecord).filter(person => person.workspaceId === workspace) : initial;
  } catch { return initial; }
}

export function savePreviewContacts(workspace: string, people: PersonRecord[]): boolean {
  return safeSetItem('kova-preview-contacts:' + workspace, JSON.stringify(people.filter(person => person.workspaceId === workspace)));
}
