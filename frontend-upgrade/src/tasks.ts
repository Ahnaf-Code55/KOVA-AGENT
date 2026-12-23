export const TASK_STATUSES = ['todo', 'progress', 'review', 'done'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_ACTOR_KINDS = ['human', 'agent', 'assistant'] as const;
export type TaskActorKind = (typeof TASK_ACTOR_KINDS)[number];

export const TASK_ACTIVITY_KINDS = ['human', 'agent', 'system'] as const;
export type TaskActivityKind = (typeof TASK_ACTIVITY_KINDS)[number];

export type TaskActor = {
  kind: TaskActorKind;
  name: string;
  photo?: string;
};

export type TaskProgressItem = {
  id: string;
  label: string;
  done: boolean;
};

export type TaskActivityEntry = {
  id: string;
  actor: string;
  action: string;
  at: number;
  detail?: string;
  kind: TaskActivityKind;
};

export type TaskRecord = {
  id: string;
  workspaceId: string;
  title: string;
  description: string;
  area: string;
  status: TaskStatus;
  assignee: TaskActor;
  supervisor: TaskActor;
  due: string;
  completed?: string;
  progress: TaskProgressItem[];
  activity: TaskActivityEntry[];
  createdAt: number;
  updatedAt: number;
};

export const TASK_MAX_TITLE = 160;
export const TASK_MAX_DESCRIPTION = 2000;
export const TASK_MAX_AREA = 64;
export const TASK_MAX_DUE = 64;
export const TASK_MAX_NAME = 80;
export const TASK_MAX_LABEL = 200;
export const TASK_MAX_PROGRESS = 50;
export const TASK_MAX_ACTIVITY = 100;
export const TASK_MAX_ID_CHARS = 96;

const TASK_ID_PATTERN = /^[A-Za-z0-9_.-]{1,96}$/;
const WORKSPACE_ID_PATTERN = /^[A-Za-z0-9_.@-]{1,96}$/;

function isFiniteTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isStringWithin(value: unknown, maxChars: number): value is string {
  return typeof value === 'string' && Array.from(value).length <= maxChars;
}

export function isValidTaskId(value: unknown): value is string {
  return typeof value === 'string' && TASK_ID_PATTERN.test(value);
}

export function isValidTaskWorkspaceId(value: unknown): value is string {
  return typeof value === 'string' && WORKSPACE_ID_PATTERN.test(value);
}

export function isTaskStatus(value: unknown): value is TaskStatus {
  return typeof value === 'string' && (TASK_STATUSES as readonly string[]).includes(value);
}

export function isTaskActor(value: unknown): value is TaskActor {
  if (!value || typeof value !== 'object') return false;
  const actor = value as Record<string, unknown>;
  return typeof actor.kind === 'string' &&
    (TASK_ACTOR_KINDS as readonly string[]).includes(actor.kind) &&
    typeof actor.name === 'string' &&
    actor.name.trim().length > 0 &&
    Array.from(actor.name.trim()).length <= TASK_MAX_NAME &&
    (actor.photo === undefined || isStringWithin(actor.photo, 512));
}

export function isTaskProgressItem(value: unknown): value is TaskProgressItem {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return isValidTaskId(item.id) &&
    typeof item.label === 'string' &&
    item.label.trim().length > 0 &&
    Array.from(item.label.trim()).length <= TASK_MAX_LABEL &&
    typeof item.done === 'boolean';
}

export function isTaskActivityEntry(value: unknown): value is TaskActivityEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return isValidTaskId(entry.id) &&
    typeof entry.actor === 'string' &&
    entry.actor.trim().length > 0 &&
    Array.from(entry.actor.trim()).length <= TASK_MAX_NAME &&
    typeof entry.action === 'string' &&
    Array.from(entry.action).length <= TASK_MAX_LABEL &&
    isFiniteTimestamp(entry.at) &&
    (entry.detail === undefined || isStringWithin(entry.detail, TASK_MAX_DESCRIPTION)) &&
    typeof entry.kind === 'string' &&
    (TASK_ACTIVITY_KINDS as readonly string[]).includes(entry.kind);
}

/** Mirrors the task record schema stored in `<hive>/tasks.json`. */
export function isTaskRecord(value: unknown): value is TaskRecord {
  if (!value || typeof value !== 'object') return false;
  const task = value as Record<string, unknown>;
  const title = typeof task.title === 'string' ? task.title.trim() : '';
  return isValidTaskId(task.id) &&
    isValidTaskWorkspaceId(task.workspaceId) &&
    title.length > 0 &&
    Array.from(title).length <= TASK_MAX_TITLE &&
    isStringWithin(task.description, TASK_MAX_DESCRIPTION) &&
    typeof task.area === 'string' &&
    task.area.trim().length > 0 &&
    Array.from(task.area.trim()).length <= TASK_MAX_AREA &&
    isTaskStatus(task.status) &&
    isTaskActor(task.assignee) &&
    isTaskActor(task.supervisor) &&
    isStringWithin(task.due, TASK_MAX_DUE) &&
    (task.completed === undefined || isStringWithin(task.completed, TASK_MAX_DUE)) &&
    Array.isArray(task.progress) &&
    task.progress.length <= TASK_MAX_PROGRESS &&
    task.progress.every(isTaskProgressItem) &&
    Array.isArray(task.activity) &&
    task.activity.length <= TASK_MAX_ACTIVITY &&
    task.activity.every(isTaskActivityEntry) &&
    isFiniteTimestamp(task.createdAt) &&
    isFiniteTimestamp(task.updatedAt);
}

/** Returns the raw `tasks` array from a hive tasks document, or null if malformed. */
export function taskDocumentTasks(value: unknown): unknown[] | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const tasks = (value as Record<string, unknown>).tasks;
  return Array.isArray(tasks) ? tasks : null;
}

/** Extracts and sorts valid tasks belonging to one workspace. */
export function extractWorkspaceTasks(value: unknown, workspaceId: string): TaskRecord[] {
  const tasks = taskDocumentTasks(value);
  if (!tasks) throw new Error('The backend returned a malformed task list.');
  if (!isValidTaskWorkspaceId(workspaceId)) throw new Error('Invalid workspace id.');
  return sortTasks(
    tasks
      .filter(isTaskRecord)
      .filter((task) => task.workspaceId === workspaceId),
  );
}

/**
 * Replaces only the active workspace's tasks while preserving every other
 * entry (including unrecognized legacy tasks) already in `tasks.json`.
 */
export function mergeWorkspaceTasks(
  documentValue: unknown,
  workspaceId: string,
  nextWorkspaceTasks: TaskRecord[],
): Record<string, unknown> {
  const tasks = taskDocumentTasks(documentValue);
  if (!tasks) throw new Error('The backend returned a malformed task list.');
  if (!isValidTaskWorkspaceId(workspaceId)) throw new Error('Invalid workspace id.');
  const preserved = tasks.filter(
    (item) => !(isTaskRecord(item) && item.workspaceId === workspaceId),
  );
  return {
    ...(documentValue as Record<string, unknown>),
    tasks: [...preserved, ...nextWorkspaceTasks],
  };
}

export function sortTasks(tasks: TaskRecord[]): TaskRecord[] {
  return [...tasks].sort(
    (a, b) => b.updatedAt - a.updatedAt || a.createdAt - b.createdAt || a.id.localeCompare(b.id),
  );
}

export function nextTaskId(now: number, existingIds: Iterable<string> = []): string {
  const used = new Set(existingIds);
  const base = `task-${Math.max(0, Math.trunc(now))}`.slice(0, TASK_MAX_ID_CHARS - 4);
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${suffix++}`;
  }
  return candidate;
}

export type NewTaskInput = {
  title: string;
  description: string;
  area: string;
  status: TaskStatus;
  assignee: TaskActor;
  supervisor: TaskActor;
  due: string;
};

export function createTaskRecord(
  workspaceId: string,
  input: NewTaskInput,
  now: number,
  existingIds: Iterable<string> = [],
): TaskRecord {
  if (!isValidTaskWorkspaceId(workspaceId)) throw new Error('Invalid workspace id.');
  const title = input.title.trim();
  if (!title) throw new Error('Enter a task title before saving the task.');
  if (Array.from(title).length > TASK_MAX_TITLE) {
    throw new Error(`Task title must be ${TASK_MAX_TITLE} characters or fewer.`);
  }
  const description = input.description.trim();
  if (Array.from(description).length > TASK_MAX_DESCRIPTION) {
    throw new Error(`Description must be ${TASK_MAX_DESCRIPTION} characters or fewer.`);
  }
  const area = input.area.trim();
  if (!area || Array.from(area).length > TASK_MAX_AREA) {
    throw new Error(`Area must be 1-${TASK_MAX_AREA} characters.`);
  }
  if (!isTaskStatus(input.status)) throw new Error('Choose a valid task status.');
  if (!isTaskActor(input.assignee) || !isTaskActor(input.supervisor)) {
    throw new Error('Choose a valid assignee and supervisor.');
  }
  if (!isStringWithin(input.due, TASK_MAX_DUE)) {
    throw new Error(`Due date must be ${TASK_MAX_DUE} characters or fewer.`);
  }
  const id = nextTaskId(now, existingIds);
  return {
    id,
    workspaceId,
    title,
    description: description || 'No description added yet.',
    area,
    status: input.status,
    assignee: { ...input.assignee },
    supervisor: { ...input.supervisor },
    due: input.due.trim() || 'No due date',
    completed: input.status === 'done' ? 'Completed' : undefined,
    progress: [{ id: `${id}-p1`, label: 'Define the next concrete step', done: false }],
    activity: [{
      id: `${id}-a1`,
      actor: 'You',
      action: 'created this task',
      at: now,
      detail: 'Saved to the workspace task store.',
      kind: 'human',
    }],
    createdAt: now,
    updatedAt: now,
  };
}

function withActivity(task: TaskRecord, next: TaskActivityEntry): TaskActivityEntry[] {
  return [next, ...task.activity].slice(0, TASK_MAX_ACTIVITY);
}

export function updateTaskStatus(
  task: TaskRecord,
  status: TaskStatus,
  now: number,
): TaskRecord {
  if (!isTaskStatus(status)) throw new Error('Choose a valid task status.');
  if (task.status === status) return task;
  const label = taskStatusLabel(status);
  const entry: TaskActivityEntry = {
    id: nextTaskId(now, task.activity.map((item) => item.id)),
    actor: 'You',
    action: `moved the task to ${label}`,
    at: now,
    detail: 'Saved to the workspace task store.',
    kind: 'human',
  };
  return {
    ...task,
    status,
    completed: status === 'done' ? 'Completed' : undefined,
    activity: withActivity(task, entry),
    updatedAt: now,
  };
}

export function toggleTaskProgressItem(
  task: TaskRecord,
  itemId: string,
  now: number,
): TaskRecord {
  const target = task.progress.find((item) => item.id === itemId);
  if (!target) return task;
  const nextDone = !target.done;
  const entry: TaskActivityEntry = {
    id: nextTaskId(now, task.activity.map((item) => item.id)),
    actor: 'You',
    action: 'updated task progress',
    at: now,
    detail: `${target.label} marked ${nextDone ? 'complete' : 'not complete'}.`,
    kind: 'human',
  };
  return {
    ...task,
    progress: task.progress.map((item) => item.id === itemId ? { ...item, done: nextDone } : item),
    activity: withActivity(task, entry),
    updatedAt: now,
  };
}

export function duplicateTaskRecord(
  source: TaskRecord,
  now: number,
  existingIds: Iterable<string> = [],
): TaskRecord {
  const id = nextTaskId(now, existingIds);
  return {
    ...source,
    id,
    title: `${source.title} (copy)`.slice(0, TASK_MAX_TITLE),
    status: 'todo',
    completed: undefined,
    progress: source.progress.map((item, index) => ({
      ...item,
      id: `${id}-p${index + 1}`,
    })),
    activity: [{
      id: `${id}-a1`,
      actor: 'You',
      action: 'duplicated this task',
      at: now,
      detail: `Copied from ${source.title}.`,
      kind: 'system',
    }],
    createdAt: now,
    updatedAt: now,
  };
}

export function taskStatusLabel(status: string): string {
  if (status === 'todo') return 'To do';
  if (status === 'progress') return 'In progress';
  if (status === 'review') return 'Needs review';
  if (status === 'done') return 'Done';
  return status || 'Unknown';
}

export function taskProgressCounts(task: TaskRecord): { done: number; total: number } {
  return {
    done: task.progress.filter((item) => item.done).length,
    total: task.progress.length,
  };
}

export function formatTaskTime(ms: number): string {
  const value = new Date(ms);
  return Number.isNaN(value.getTime()) ? 'Unknown time' : value.toLocaleString();
}

export function formatDueDateInput(value: string): string {
  if (!value) return 'No due date';
  const [year, month, day] = value.split('-').map(Number);
  if (!year || !month || !day || month < 1 || month > 12 || day < 1 || day > 31) {
    return 'No due date';
  }
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `Due ${months[month - 1]} ${day}`;
}
