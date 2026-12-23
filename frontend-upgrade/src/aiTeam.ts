import type { TaskRecord } from './tasks';

export const AI_AGENT_KINDS = ['orchestrator', 'manager', 'assistant', 'employee'] as const;
export type AiAgentKind = (typeof AI_AGENT_KINDS)[number];

export const AI_AGENT_STATUSES = ['Ready', 'In queue', 'Working'] as const;
export type AiAgentStatus = (typeof AI_AGENT_STATUSES)[number];

export const AI_AGENT_PERMISSIONS = [
  'Read-only',
  'Draft only',
  'Edit with approval',
  'Local drafts only',
] as const;
export type AiAgentPermission = (typeof AI_AGENT_PERMISSIONS)[number];

export const AI_AGENT_BUDGETS = ['$1.00', '$2.00', '$5.00'] as const;
export type AiAgentBudget = (typeof AI_AGENT_BUDGETS)[number];

export const AI_AGENT_APPROVALS = ['Required', 'Ask first', 'Not required'] as const;
export type AiAgentApproval = (typeof AI_AGENT_APPROVALS)[number];

export const AI_AGENT_PROVIDERS = ['Codex', 'Claude', 'Local demo'] as const;

export const AI_AGENT_ICONS = [
  'brand',
  'home',
  'layers',
  'sparkle',
  'check-square',
  'calendar',
  'search',
  'bell',
  'code',
  'cube',
  'leaf',
  'gear',
  'user',
  'users',
  'chevron-down',
  'ellipsis',
  'board',
  'list',
  'plus',
  'check-circle',
  'check',
  'message',
  'activity',
  'database',
  'paperclip',
  'send',
  'play',
  'external',
  'shield',
  'laptop',
  'wallet',
  'pencil',
  'file-text',
  'flask',
  'thumb',
  'close',
  'branch',
  'folder',
  'flag',
  'trash',
] as const;
export type AiAgentIcon = (typeof AI_AGENT_ICONS)[number];

export type AiAgentMemoryItem = {
  id: string;
  label: string;
  value: string;
};

export type AiAgentRecord = {
  workspaceId: string;
  id: string;
  name: string;
  role: string;
  kind: AiAgentKind;
  department: string;
  icon: AiAgentIcon;
  provider: string;
  device: string;
  online: boolean;
  status: AiAgentStatus;
  permissions: AiAgentPermission;
  budget: AiAgentBudget;
  approvals: AiAgentApproval;
  actionLabel: string;
  memory: AiAgentMemoryItem[];
  createdAt: number;
  updatedAt: number;
};

export type AiAgentFormPatch = {
  name: string;
  role: string;
  provider: string;
  device: string;
};

export type AiAgentPatch = Partial<Pick<
  AiAgentRecord,
  | 'name'
  | 'role'
  | 'provider'
  | 'device'
  | 'online'
  | 'status'
  | 'permissions'
  | 'budget'
  | 'approvals'
  | 'actionLabel'
  | 'memory'
>>;

export const AI_AGENT_MAX_ID_CHARS = 96;
export const AI_AGENT_MAX_NAME = 80;
export const AI_AGENT_MAX_ROLE = 120;
export const AI_AGENT_MAX_DEPARTMENT = 64;
export const AI_AGENT_MAX_PROVIDER = 64;
export const AI_AGENT_MAX_DEVICE = 120;
export const AI_AGENT_MAX_ACTION_LABEL = 80;
export const AI_AGENT_MAX_MEMORY_ITEMS = 50;
export const AI_AGENT_MAX_MEMORY_LABEL = 80;
export const AI_AGENT_MAX_MEMORY_VALUE = 1000;
export const AI_AGENT_MAX_MEMORY_BYTES = 64 * 1024;

const AI_AGENT_ID_PATTERN = /^[A-Za-z0-9_.@-]{1,96}$/;

function isFiniteTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isStringWithin(value: unknown, minChars: number, maxChars: number): value is string {
  if (typeof value !== 'string') return false;
  const length = Array.from(value.trim()).length;
  return length >= minChars && length <= maxChars;
}

function isOneOf<T extends string>(value: unknown, options: readonly T[]): value is T {
  return typeof value === 'string' && (options as readonly string[]).includes(value);
}

export function isValidAiAgentId(value: unknown): value is string {
  return typeof value === 'string' && AI_AGENT_ID_PATTERN.test(value);
}

export function isAiAgentKind(value: unknown): value is AiAgentKind {
  return isOneOf(value, AI_AGENT_KINDS);
}

export function isAiAgentIcon(value: unknown): value is AiAgentIcon {
  return isOneOf(value, AI_AGENT_ICONS);
}

export function isAiAgentMemoryItem(value: unknown): value is AiAgentMemoryItem {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return isValidAiAgentId(item.id) &&
    isStringWithin(item.label, 1, AI_AGENT_MAX_MEMORY_LABEL) &&
    isStringWithin(item.value, 1, AI_AGENT_MAX_MEMORY_VALUE);
}

/** Mirrors the validated SQLite AI team record returned by the Rust backend. */
export function isAiAgentRecord(value: unknown): value is AiAgentRecord {
  if (!value || typeof value !== 'object') return false;
  const agent = value as Record<string, unknown>;
  return isValidAiAgentId(agent.workspaceId) &&
    isValidAiAgentId(agent.id) &&
    isStringWithin(agent.name, 1, AI_AGENT_MAX_NAME) &&
    isStringWithin(agent.role, 1, AI_AGENT_MAX_ROLE) &&
    isAiAgentKind(agent.kind) &&
    isStringWithin(agent.department, 1, AI_AGENT_MAX_DEPARTMENT) &&
    isAiAgentIcon(agent.icon) &&
    isStringWithin(agent.provider, 1, AI_AGENT_MAX_PROVIDER) &&
    isStringWithin(agent.device, 1, AI_AGENT_MAX_DEVICE) &&
    typeof agent.online === 'boolean' &&
    isOneOf(agent.status, AI_AGENT_STATUSES) &&
    isOneOf(agent.permissions, AI_AGENT_PERMISSIONS) &&
    isOneOf(agent.budget, AI_AGENT_BUDGETS) &&
    isOneOf(agent.approvals, AI_AGENT_APPROVALS) &&
    isStringWithin(agent.actionLabel, 1, AI_AGENT_MAX_ACTION_LABEL) &&
    Array.isArray(agent.memory) &&
    agent.memory.length <= AI_AGENT_MAX_MEMORY_ITEMS &&
    agent.memory.every(isAiAgentMemoryItem) &&
    isFiniteTimestamp(agent.createdAt) &&
    isFiniteTimestamp(agent.updatedAt);
}

export function sortAgents(agents: AiAgentRecord[]): AiAgentRecord[] {
  return [...agents].sort(
    (a, b) => b.updatedAt - a.updatedAt ||
      a.name.localeCompare(b.name) ||
      a.id.localeCompare(b.id),
  );
}

/** Validates the list envelope and keeps only records scoped to one workspace. */
export function extractWorkspaceAgents(value: unknown, workspaceId: string): AiAgentRecord[] {
  if (!isValidAiAgentId(workspaceId)) throw new Error('Invalid workspace id.');
  if (!Array.isArray(value)) throw new Error('The backend returned a malformed AI team list.');
  return sortAgents(
    value
      .filter(isAiAgentRecord)
      .filter((agent) => agent.workspaceId === workspaceId),
  );
}

export function defaultDepartment(workspace: 'company' | 'personal'): string {
  return workspace === 'company' ? 'Engineering' : 'Personal';
}

export function departmentOptions(
  workspace: 'company' | 'personal',
  agents: AiAgentRecord[],
): string[] {
  const defaults = workspace === 'company'
    ? ['Engineering', 'Product', 'Design', 'Operations']
    : ['Personal'];
  const seen = new Set(defaults);
  const options = [...defaults];
  for (const agent of agents) {
    if (!seen.has(agent.department)) {
      seen.add(agent.department);
      options.push(agent.department);
    }
  }
  return options;
}

export function agentIdFromName(name: string, existingIds: Iterable<string> = []): string {
  const used = new Set(existingIds);
  let base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.@-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, AI_AGENT_MAX_ID_CHARS - 8);
  if (!base) base = 'agent';
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    const tail = `-${suffix++}`;
    candidate = `${base.slice(0, AI_AGENT_MAX_ID_CHARS - tail.length)}${tail}`;
  }
  return candidate;
}

export function toAiAgentInput(agent: AiAgentRecord) {
  return {
    id: agent.id,
    name: agent.name,
    role: agent.role,
    kind: agent.kind,
    department: agent.department,
    icon: agent.icon,
    provider: agent.provider,
    device: agent.device,
    online: agent.online,
    status: agent.status,
    permissions: agent.permissions,
    budget: agent.budget,
    approvals: agent.approvals,
    actionLabel: agent.actionLabel,
    memory: agent.memory.map((item) => ({ ...item })),
  };
}

function cleanAgentField(
  label: string,
  value: string,
  maxChars: number,
): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${label} is required.`);
  if (Array.from(trimmed).length > maxChars) {
    throw new Error(`${label} must be ${maxChars} characters or fewer.`);
  }
  return trimmed;
}

export function createAgentRecord(
  workspaceId: string,
  input: AiAgentFormPatch & { workspace: 'company' | 'personal'; department: string },
  now: number,
  existingIds: Iterable<string> = [],
): AiAgentRecord {
  if (!isValidAiAgentId(workspaceId)) throw new Error('Invalid workspace id.');
  const name = cleanAgentField('Agent name', input.name, AI_AGENT_MAX_NAME);
  const role = cleanAgentField('Agent role', input.role, AI_AGENT_MAX_ROLE);
  const department = cleanAgentField('Department', input.department, AI_AGENT_MAX_DEPARTMENT);
  const provider = cleanAgentField('Provider', input.provider, AI_AGENT_MAX_PROVIDER);
  const device = cleanAgentField('Device', input.device, AI_AGENT_MAX_DEVICE);
  const id = agentIdFromName(name, existingIds);
  const record: AiAgentRecord = {
    workspaceId,
    id,
    name,
    role,
    kind: 'employee',
    department,
    icon: 'sparkle',
    provider,
    device,
    online: true,
    status: 'Ready',
    permissions: input.workspace === 'personal' ? 'Local drafts only' : 'Read-only',
    budget: '$2.00',
    approvals: 'Required',
    actionLabel: 'Review assigned tasks',
    memory: [],
    createdAt: now,
    updatedAt: now,
  };
  if (!isAiAgentRecord(record)) throw new Error('The agent details are invalid.');
  return record;
}

export function updateAgentRecord(
  agent: AiAgentRecord,
  patch: AiAgentPatch,
  now: number,
): AiAgentRecord {
  const next: AiAgentRecord = {
    ...agent,
    ...patch,
    name: patch.name !== undefined ? patch.name.trim() : agent.name,
    role: patch.role !== undefined ? patch.role.trim() : agent.role,
    provider: patch.provider !== undefined ? patch.provider.trim() : agent.provider,
    device: patch.device !== undefined ? patch.device.trim() : agent.device,
    actionLabel: patch.actionLabel !== undefined
      ? patch.actionLabel.trim()
      : agent.actionLabel,
    memory: (patch.memory ?? agent.memory).map((item) => ({
      ...item,
      label: item.label.trim(),
      value: item.value.trim(),
    })),
    createdAt: agent.createdAt,
    updatedAt: now,
  };
  if (!isAiAgentRecord(next)) throw new Error('The agent update is invalid.');
  return next;
}

export function formatAgentTime(ms: number): string {
  const value = new Date(ms);
  return Number.isNaN(value.getTime()) ? 'Unknown time' : value.toLocaleString();
}

/** Matches workspace tasks assigned to an agent by name and actor kind. */
export function tasksForAgent(agent: AiAgentRecord, tasks: TaskRecord[]): TaskRecord[] {
  const expectedKind = agent.kind === 'assistant' ? 'assistant' : 'agent';
  const name = agent.name.trim().toLowerCase();
  return tasks.filter((task) =>
    task.assignee.kind === expectedKind &&
    task.assignee.name.trim().toLowerCase() === name,
  );
}
