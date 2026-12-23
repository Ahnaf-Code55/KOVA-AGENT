export type WorkspaceKind = 'company' | 'personal';

export type WorkspaceRecord = {
  id: string;
  name: string;
  kind: WorkspaceKind;
};

export type WorkspaceSnapshot = {
  activeId: string;
  workspaces: WorkspaceRecord[];
};

const WORKSPACE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const WORKSPACE_NAME_MAX_CHARS = 64;
const MAX_WORKSPACES = 32;

function isWorkspaceRecord(value: unknown): value is WorkspaceRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const trimmedName = typeof record.name === 'string' ? record.name.trim() : '';
  return typeof record.id === 'string' &&
    WORKSPACE_ID_PATTERN.test(record.id) &&
    typeof record.name === 'string' &&
    trimmedName.length > 0 &&
    Array.from(trimmedName).length <= WORKSPACE_NAME_MAX_CHARS &&
    (record.kind === 'company' || record.kind === 'personal');
}

/** Validate the snapshot returned by workspace_list / workspace_switch / workspace_create. */
export function parseWorkspaceSnapshot(value: unknown): { snapshot: WorkspaceSnapshot; selected: WorkspaceRecord } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The backend returned a malformed workspace snapshot.');
  }
  const raw = value as Record<string, unknown>;
  if (typeof raw.activeId !== 'string' ||
    !WORKSPACE_ID_PATTERN.test(raw.activeId) ||
    !Array.isArray(raw.workspaces) ||
    raw.workspaces.length > MAX_WORKSPACES ||
    !isWorkspaceRecord(raw.active) ||
    raw.active.id !== raw.activeId) {
    throw new Error('The backend returned a malformed workspace snapshot.');
  }
  const workspaces: WorkspaceRecord[] = [];
  const ids = new Set<string>();
  for (const item of raw.workspaces) {
    if (!isWorkspaceRecord(item) || ids.has(item.id)) {
      throw new Error('The backend returned a malformed workspace snapshot.');
    }
    ids.add(item.id);
    workspaces.push({ id: item.id, name: item.name, kind: item.kind });
  }
  const selected = workspaces.find((workspace) => workspace.id === raw.activeId);
  if (!selected) throw new Error('The active workspace is missing from the backend response.');
  return { snapshot: { activeId: raw.activeId, workspaces }, selected };
}
