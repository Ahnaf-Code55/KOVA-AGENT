import { safeGetItem, safeSetItem } from './storage.ts';
import { parseWorkspaceSnapshot, type WorkspaceRecord } from './workspace.ts';

const KEY = 'kova-preview-workspaces';
const defaults: WorkspaceRecord[] = [
  { id: 'company', name: 'Company', kind: 'company' },
  { id: 'personal', name: 'Personal', kind: 'personal' },
];
let session: ReturnType<typeof parseWorkspaceSnapshot>['snapshot'] | null = null;

function snapshot() {
  if (session) return session;
  try { session = parseWorkspaceSnapshot(JSON.parse(safeGetItem(KEY) ?? 'null')).snapshot; }
  catch { session = { activeId: 'company', workspaces: defaults }; }
  return session;
}

export async function previewWorkspaceInvoke(command: string, args: Record<string, unknown> = {}) {
  const current = snapshot();
  if (command === 'workspace_list') return { ...current, active: current.workspaces.find(w => w.id === current.activeId) };
  let workspaces = current.workspaces;
  let id = args.id;
  if (command === 'workspace_create') {
    const name = typeof args.name === 'string' ? args.name.trim() : '';
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || !name || name.length > 64 ||
      (args.kind !== 'company' && args.kind !== 'personal') || workspaces.length >= 32 || workspaces.some(w => w.id === id)) {
      throw new Error('Invalid or duplicate workspace.');
    }
    workspaces = [...workspaces, { id, name, kind: args.kind }];
  } else if (command !== 'workspace_switch') throw new Error('Unknown workspace operation.');
  const active = workspaces.find(w => w.id === id);
  if (!active) throw new Error('Workspace not found.');
  session = { activeId: active.id, workspaces };
  safeSetItem(KEY, JSON.stringify({ ...session, active }));
  return { ...session, active };
}
