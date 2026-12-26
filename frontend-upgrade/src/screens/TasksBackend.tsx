import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isPersonRecord } from '../comms';
import type { PersonRecord } from '../comms';
import {
  createTaskRecord,
  duplicateTaskRecord,
  extractWorkspaceTasks,
  formatDueDateInput,
  formatTaskTime,
  isValidTaskWorkspaceId,
  mergeWorkspaceTasks,
  sortTasks,
  TASK_MAX_DESCRIPTION,
  TASK_MAX_TITLE,
  taskDocumentTasks,
  taskProgressCounts,
  taskStatusLabel,
  toggleTaskProgressItem,
  updateTaskStatus,
} from '../tasks';
import type {
  NewTaskInput,
  TaskActor,
  TaskRecord,
  TaskStatus,
} from '../tasks';
import { createRequestGate } from '../governorEvals';
import { Avatar, DemoTag, DemoToast, MenuButton, useTransientNotice, WorkDialog } from './work-ui';
import { Icon, type WorkIconName } from './work-icons';
import './work.css';
import './work-v1.css';

type Workspace = 'company' | 'personal';

const COLUMNS: { id: TaskStatus; label: string }[] = [
  { id: 'todo', label: 'To do' },
  { id: 'progress', label: 'In progress' },
  { id: 'review', label: 'Needs review' },
  { id: 'done', label: 'Done' },
];

const COMPANY_AREAS = ['Engineering', 'Product', 'Design', 'Operations'];
const PERSONAL_AREAS = ['Personal', 'Home', 'Health', 'Finance', 'Learning'];

const AREA_ICONS: Record<string, WorkIconName> = {
  Engineering: 'code',
  Product: 'cube',
  Design: 'leaf',
  Operations: 'gear',
  Personal: 'user',
  Home: 'home',
  Health: 'check-circle',
  Finance: 'wallet',
  Learning: 'file-text',
};

function actorKey(actor: TaskActor): string {
  return `${actor.kind}:${actor.name}`;
}

function actorBadge(actor: TaskActor): string {
  if (actor.kind === 'agent') return 'AI';
  if (actor.kind === 'assistant') return 'Assistant';
  return '';
}

function uniqueActors(actors: TaskActor[]): TaskActor[] {
  const seen = new Set<string>();
  return actors.filter((actor) => {
    const key = actorKey(actor).toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function buildAssignees(workspace: Workspace, people: PersonRecord[]): TaskActor[] {
  const self: TaskActor = { kind: 'human', name: workspace === 'company' ? 'Ahnaf' : 'You' };
  const contacts: TaskActor[] = people.map((person) => ({ kind: 'human', name: person.name }));
  const agents: TaskActor[] = (workspace === 'company' ? ['Atlas', 'Forge'] : ['LYRA', 'Atlas'])
    .map((name) => ({ kind: 'agent', name }));
  return uniqueActors([self, ...contacts, ...agents]);
}

function buildSupervisor(workspace: Workspace): TaskActor {
  return { kind: 'human', name: workspace === 'company' ? 'Ahnaf' : 'You' };
}

function TaskCreateDialogBackend({
  workspace,
  areaOptions,
  assignees,
  initialStatus,
  onCreate,
  onClose,
}: {
  workspace: Workspace;
  areaOptions: string[];
  assignees: TaskActor[];
  initialStatus: TaskStatus;
  onCreate: (input: NewTaskInput) => Promise<void>;
  onClose: () => void;
}) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [area, setArea] = useState(areaOptions[0] ?? 'Engineering');
  const [status, setStatus] = useState<TaskStatus>(initialStatus);
  const [assigneeKey, setAssigneeKey] = useState(actorKey(assignees[0]));
  const [due, setDue] = useState(() => {
    const date = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError('Enter a task title before saving the task.');
      return;
    }
    if (Array.from(cleanTitle).length > TASK_MAX_TITLE) {
      setError(`Task title must be ${TASK_MAX_TITLE} characters or fewer.`);
      return;
    }
    const assignee = assignees.find((actor) => actorKey(actor) === assigneeKey) ?? assignees[0];
    setBusy(true);
    setError('');
    try {
      await onCreate({
        title: cleanTitle,
        description,
        area,
        status,
        assignee,
        supervisor: buildSupervisor(workspace),
        due: formatDueDateInput(due),
      });
      onClose();
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <WorkDialog
      title="New task"
      description="Saved to the workspace task store through the Rust backend."
      onClose={onClose}
    >
      <form className="ox-form" onSubmit={submit} noValidate>
        <div className="ox-field ox-field--full">
          <label htmlFor="ox-backend-task-title">Task title</label>
          <input
            id="ox-backend-task-title"
            value={title}
            maxLength={TASK_MAX_TITLE}
            disabled={busy}
            onChange={(event) => {
              setTitle(event.target.value);
              if (error) setError('');
            }}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? 'ox-backend-task-title-error' : undefined}
            placeholder="e.g. Prepare release checklist"
            autoComplete="off"
          />
          {error && (
            <p id="ox-backend-task-title-error" className="ox-field-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="ox-field ox-field--full">
          <label htmlFor="ox-backend-task-description">Description</label>
          <textarea
            id="ox-backend-task-description"
            rows={3}
            maxLength={TASK_MAX_DESCRIPTION}
            value={description}
            disabled={busy}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="What needs to happen?"
          />
        </div>
        <div className="ox-field">
          <label htmlFor="ox-backend-task-area">{workspace === 'company' ? 'Department' : 'Area'}</label>
          <select
            id="ox-backend-task-area"
            value={area}
            disabled={busy}
            onChange={(event) => setArea(event.target.value)}
          >
            {areaOptions.map((option) => (
              <option key={option}>{option}</option>
            ))}
          </select>
        </div>
        <div className="ox-field">
          <label htmlFor="ox-backend-task-status">Status</label>
          <select
            id="ox-backend-task-status"
            value={status}
            disabled={busy}
            onChange={(event) => setStatus(event.target.value as TaskStatus)}
          >
            {COLUMNS.map((column) => (
              <option key={column.id} value={column.id}>
                {column.label}
              </option>
            ))}
          </select>
        </div>
        <div className="ox-field">
          <label htmlFor="ox-backend-task-assignee">Assignee</label>
          <select
            id="ox-backend-task-assignee"
            value={assigneeKey}
            disabled={busy}
            onChange={(event) => setAssigneeKey(event.target.value)}
          >
            {assignees.map((actor) => (
              <option key={actorKey(actor)} value={actorKey(actor)}>
                {actor.name}
                {actor.kind !== 'human' ? ' (AI)' : ''}
              </option>
            ))}
          </select>
        </div>
        <div className="ox-field">
          <label htmlFor="ox-backend-task-due">Due date</label>
          <input
            id="ox-backend-task-due"
            type="date"
            value={due}
            disabled={busy}
            onChange={(event) => setDue(event.target.value)}
          />
        </div>
        <p className="ox-form-note ox-field--full">
          Saved under {workspace === 'company' ? 'the company workspace' : 'your personal workspace'} in
          the backend task store. No agent run starts automatically.
        </p>
        <div className="ox-form-actions ox-field--full">
          <button type="button" className="ox-btn ox-btn--ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="ox-btn ox-btn--primary" disabled={busy || !title.trim()}>
            <Icon name="plus" size={17} />
            {busy ? 'Saving…' : 'Save task'}
          </button>
        </div>
      </form>
    </WorkDialog>
  );
}

/** Tauri-backed Tasks screen. Browser preview uses the demo screen. */
export default function TasksBackend({
  workspace,
  workspaceId,
}: {
  workspace: Workspace;
  workspaceId: string | null;
}) {
  const isCompany = workspace === 'company';
  const defaultAreas = isCompany ? COMPANY_AREAS : PERSONAL_AREAS;
  const areaHeading = isCompany ? 'DEPARTMENTS' : 'LISTS';
  const allAreasLabel = isCompany ? 'All departments' : 'All areas';
  const areaFieldLabel = isCompany ? 'Department' : 'Area';
  const title = isCompany ? 'Company task board' : 'Personal task board';
  const subtitle = isCompany
    ? 'Workspace tasks stored by the Rust backend'
    : 'Private tasks stored by the Rust backend';
  const myAssignmentsName = isCompany ? 'Ahnaf' : 'You';

  const [tasks, setTasks] = useState<TaskRecord[] | null>(null);
  const [people, setPeople] = useState<PersonRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [revision, setRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [view, setView] = useState<'board' | 'list'>('board');
  const [filterArea, setFilterArea] = useState('all');
  const [filterAssignee, setFilterAssignee] = useState('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createDialog, setCreateDialog] = useState<{ open: boolean; status: TaskStatus }>({
    open: false,
    status: 'todo',
  });
  const [notice, setNotice] = useTransientNotice();

  const loadGate = useRef(createRequestGate());
  const workspaceRef = useRef(workspaceId);
  workspaceRef.current = workspaceId;

  useEffect(() => {
    if (!workspaceId) {
      setTasks(null);
      setPeople([]);
      setLoading(false);
      setError('');
      setActionError('');
      setSaving(false);
      setSelectedId(null);
      setFilterArea('all');
      setFilterAssignee('all');
      setCreateDialog({ open: false, status: 'todo' });
      return;
    }
    const gate = loadGate.current;
    const token = gate.next();
    setTasks(null);
    setPeople([]);
    setLoading(true);
    setError('');
    setActionError('');
    setSaving(false);
    setSelectedId(null);
    setFilterArea('all');
    setFilterAssignee('all');
    setCreateDialog({ open: false, status: 'todo' });
    Promise.all([
      invoke<unknown>('hive_read_tasks'),
      invoke<unknown>('people_list', { workspaceId }),
    ]).then(([tasksRaw, peopleRaw]) => {
      if (!gate.isCurrent(token)) return;
      if (!Array.isArray(peopleRaw)) {
        throw new Error('The backend returned a malformed contact list.');
      }
      const loadedTasks = extractWorkspaceTasks(tasksRaw, workspaceId);
      const loadedPeople = peopleRaw
        .filter(isPersonRecord)
        .filter((person) => person.workspaceId === workspaceId)
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      setTasks(loadedTasks);
      setPeople(loadedPeople);
      setSelectedId(loadedTasks[0]?.id ?? null);
    }).catch((reason) => {
      if (!gate.isCurrent(token)) return;
      setTasks(null);
      setError(String(reason));
    }).finally(() => {
      if (gate.isCurrent(token)) setLoading(false);
    });
    return () => { gate.invalidate(); };
  }, [workspaceId, revision]);

  useEffect(() => () => {
    loadGate.current.invalidate();
  }, []);

  const areaOptions = useMemo(() => {
    const seen = new Set<string>(defaultAreas);
    const options = [...defaultAreas];
    (tasks ?? []).forEach((task) => {
      if (!seen.has(task.area)) {
        seen.add(task.area);
        options.push(task.area);
      }
    });
    return options;
  }, [tasks, defaultAreas]);

  const assignees = useMemo(() => buildAssignees(workspace, people), [workspace, people]);

  const filtered = useMemo(() => (tasks ?? []).filter(
    (task) =>
      (filterArea === 'all' || task.area === filterArea) &&
      (filterAssignee === 'all' || task.assignee.name === filterAssignee),
  ), [tasks, filterArea, filterAssignee]);

  useEffect(() => {
    if (selectedId && filtered.some((task) => task.id === selectedId)) return;
    setSelectedId(filtered[0]?.id ?? null);
  }, [filtered, selectedId]);

  const selected = filtered.find((task) => task.id === selectedId) ?? null;
  const assigneeOptions = useMemo(() => {
    const seen: string[] = [];
    (tasks ?? []).forEach((task) => {
      if (!seen.includes(task.assignee.name)) seen.push(task.assignee.name);
    });
    return seen;
  }, [tasks]);
  const hasFilters = filterArea !== 'all' || filterAssignee !== 'all';

  function clearFilters() {
    setFilterArea('all');
    setFilterAssignee('all');
  }

  function refresh() {
    setNotice('');
    setActionError('');
    setRevision((value) => value + 1);
  }

  function selectTask(id: string) {
    setSelectedId(id);
    setActionError('');
  }

  async function commitTasks(
    build: (current: TaskRecord[], now: number) => {
      tasks: TaskRecord[];
      notice: string;
      selectId?: string;
    },
    activeWorkspace: string,
  ): Promise<void> {
    if (saving) throw new Error('Another task update is still saving.');
    setSaving(true);
    setActionError('');
    try {
      const tasksRaw = await invoke<unknown>('hive_read_tasks');
      if (taskDocumentTasks(tasksRaw) === null) {
        throw new Error('The backend returned a malformed task list.');
      }
      const current = extractWorkspaceTasks(tasksRaw, activeWorkspace);
      const now = Date.now();
      const result = build(current, now);
      const nextTasks = sortTasks(result.tasks);
      const payload = mergeWorkspaceTasks(tasksRaw, activeWorkspace, nextTasks);
      const saved = await invoke<unknown>('hive_write_tasks', { payload });
      if (taskDocumentTasks(saved) === null) {
        throw new Error('The backend returned a malformed task list.');
      }
      if (workspaceRef.current !== activeWorkspace) return;
      setTasks(nextTasks);
      if (result.selectId) setSelectedId(result.selectId);
      setNotice(result.notice);
    } catch (reason) {
      if (workspaceRef.current === activeWorkspace) setActionError(String(reason));
      throw reason;
    } finally {
      setSaving(false);
    }
  }

  async function createTask(input: NewTaskInput): Promise<void> {
    if (!workspaceId) throw new Error('Connect a workspace before saving tasks.');
    const activeWorkspace = workspaceId;
    await commitTasks((current, now) => {
      const record = createTaskRecord(
        activeWorkspace,
        input,
        now,
        current.map((task) => task.id),
      );
      return {
        tasks: [record, ...current],
        notice: `Saved “${record.title}” to the workspace task store.`,
        selectId: record.id,
      };
    }, activeWorkspace);
  }

  function toggleProgress(taskId: string, itemId: string) {
    if (!workspaceId || saving) return;
    const activeWorkspace = workspaceId;
    void commitTasks((current, now) => {
      const next = current.map((task) =>
        task.id === taskId ? toggleTaskProgressItem(task, itemId, now) : task);
      const updated = next.find((task) => task.id === taskId);
      const label = updated?.progress.find((item) => item.id === itemId)?.label ?? 'progress';
      return {
        tasks: next,
        selectId: taskId,
        notice: `Saved progress for “${label}”.`,
      };
    }, activeWorkspace).catch((reason) => {
      // commitTasks already sets actionError; surface any rejection it could not.
      if (workspaceRef.current === activeWorkspace) setActionError(String(reason));
    });
  }

  function moveTask(taskId: string, status: TaskStatus) {
    if (!workspaceId || saving) return;
    const activeWorkspace = workspaceId;
    void commitTasks((current, now) => {
      const next = current.map((task) =>
        task.id === taskId ? updateTaskStatus(task, status, now) : task);
      return {
        tasks: next,
        selectId: taskId,
        notice: `Moved task to ${taskStatusLabel(status)}.`,
      };
    }, activeWorkspace).catch((reason) => {
      if (workspaceRef.current === activeWorkspace) setActionError(String(reason));
    });
  }

  function duplicateTask(taskId: string) {
    if (!workspaceId || saving) return;
    const activeWorkspace = workspaceId;
    void commitTasks((current, now) => {
      const source = current.find((task) => task.id === taskId);
      if (!source) throw new Error('The task could not be found.');
      const copy = duplicateTaskRecord(source, now, current.map((task) => task.id));
      return {
        tasks: [copy, ...current],
        selectId: copy.id,
        notice: `Duplicated “${source.title}”.`,
      };
    }, activeWorkspace).catch((reason) => {
      if (workspaceRef.current === activeWorkspace) setActionError(String(reason));
    });
  }

  if (!workspaceId) {
    return <main className="kova-diagnostics">
      <p role="status">Connect a workspace in Workspace settings to load tasks.</p>
    </main>;
  }

  const detailMenuItems = selected
    ? [
        ...COLUMNS.filter((column) => column.id !== selected.status).map((column) => ({
          label: `Move to ${column.label}`,
          icon: (column.id === 'done' ? 'check-circle' : 'flag') as WorkIconName,
          onSelect: () => moveTask(selected.id, column.id),
          disabled: saving,
        })),
        {
          label: 'Duplicate task',
          icon: 'file-text' as WorkIconName,
          onSelect: () => duplicateTask(selected.id),
          disabled: saving,
        },
      ]
    : [];

  const counts = selected ? taskProgressCounts(selected) : null;

  return (
    <div className="ox-screen ox-v1 ox-tasks" data-workspace={workspace} data-screen="tasks" data-has-detail={selected ? 'true' : undefined}>
      <aside className="ox-tasks-side" aria-label={isCompany ? 'Company departments' : 'Personal lists'}>
        <div className="ox-side-head">
          <h1>Tasks</h1>
          <p>Task filters</p>
        </div>
        <hr className="ox-rule" />
        <h2 className="ox-side-label">{areaHeading}</h2>
        <nav className="ox-side-nav" aria-label={isCompany ? 'Filter tasks by department' : 'Filter tasks by list'}>
          <button
            type="button"
            className={`ox-side-item ${filterArea === 'all' && filterAssignee === 'all' ? 'is-active' : ''}`}
            aria-pressed={filterArea === 'all' && filterAssignee === 'all'}
            onClick={() => {
              setFilterArea('all');
              setFilterAssignee('all');
            }}
          >
            <Icon name="layers" size={21} />
            <span>{allAreasLabel}</span>
          </button>
          {areaOptions.map((area) => (
            <button
              key={area}
              type="button"
              className={`ox-side-item ${filterArea === area && filterAssignee === 'all' ? 'is-active' : ''}`}
              aria-pressed={filterArea === area && filterAssignee === 'all'}
              onClick={() => {
                setFilterArea(area);
                setFilterAssignee('all');
              }}
            >
              <Icon name={AREA_ICONS[area] ?? 'folder'} size={21} />
              <span>{area}</span>
            </button>
          ))}
        </nav>
        <hr className="ox-rule" />
        <button
          type="button"
          className={`ox-mine ${filterAssignee === myAssignmentsName ? 'is-active' : ''}`}
          aria-pressed={filterAssignee === myAssignmentsName}
          onClick={() => {
            setFilterAssignee(filterAssignee === myAssignmentsName ? 'all' : myAssignmentsName);
            setFilterArea('all');
          }}
        >
          <Icon name="user" size={21} />
          <span>{isCompany ? 'My assignments' : 'My tasks'}</span>
        </button>
        <p className="ox-side-note">
          <DemoTag>Rust backend</DemoTag>
          Workspace-scoped · {tasks?.length ?? 0} task{tasks?.length === 1 ? '' : 's'}
        </p>
      </aside>

      <main className="ox-tasks-main">
        <header className="ox-page-head">
          <div>
            <h1>{title}</h1>
            <p>{subtitle} · {workspaceId}</p>
          </div>
        </header>

        <div className="ox-toolbar" role="group" aria-label="Task board controls">
          <div className="ox-segment" role="group" aria-label="Task view">
            <button
              type="button"
              className={view === 'board' ? 'is-active' : ''}
              aria-pressed={view === 'board'}
              onClick={() => setView('board')}
            >
              <Icon name="board" size={19} />
              Board
            </button>
            <button
              type="button"
              className={view === 'list' ? 'is-active' : ''}
              aria-pressed={view === 'list'}
              onClick={() => setView('list')}
            >
              <Icon name="list" size={19} />
              List
            </button>
          </div>

          <div className="ox-filters">
            <label className="ox-select">
              <span className="ox-sr">Filter by {areaFieldLabel.toLowerCase()}</span>
              <Icon name="layers" size={19} />
              <select
                value={filterArea}
                onChange={(event) => {
                  setFilterArea(event.target.value);
                  setFilterAssignee('all');
                }}
              >
                <option value="all">{allAreasLabel}</option>
                {areaOptions.map((area) => (
                  <option key={area} value={area}>
                    {area}
                  </option>
                ))}
              </select>
              <Icon name="chevron-down" size={17} className="ox-select-chevron" />
            </label>

            <label className="ox-select">
              <span className="ox-sr">Filter by assignee</span>
              <Icon name="users" size={19} />
              <select value={filterAssignee} onChange={(event) => setFilterAssignee(event.target.value)}>
                <option value="all">Assignee: all</option>
                {assigneeOptions.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
              <Icon name="chevron-down" size={17} className="ox-select-chevron" />
            </label>
          </div>

          <button
            type="button"
            className="ox-btn ox-btn--outline ox-new-task"
            onClick={refresh}
            disabled={loading || saving}
          >
            <Icon name="activity" size={18} />
            Refresh
          </button>
          <button
            type="button"
            className="ox-btn ox-btn--primary"
            onClick={() => setCreateDialog({ open: true, status: 'todo' })}
            disabled={loading || saving || tasks === null}
          >
            <Icon name="plus" size={19} />
            New task
          </button>
        </div>

        {actionError && (
          <div className="ox-loading" role="alert">
            <span>Task update failed: {actionError}</span>
          </div>
        )}
        {(saving || (loading && tasks !== null)) && (
          <div className="ox-loading" role="status" aria-live="polite">
            <span className="ox-spinner" aria-hidden="true" />
            {saving ? 'Saving to the workspace task store…' : 'Refreshing workspace tasks…'}
          </div>
        )}

        {error ? (
          <div className="ox-empty" role="alert">
            <Icon name="flag" size={30} />
            <h2>Could not load tasks</h2>
            <p>{error}</p>
            <button type="button" className="ox-btn ox-btn--outline" onClick={refresh}>
              Retry
            </button>
          </div>
        ) : tasks === null ? (
          <div className="ox-v1-loading" role="status" aria-live="polite">
            <p className="ox-v1-loading-label">Loading workspace tasks…</p>
            <div className="ox-v1-skeleton-board" aria-hidden="true">
              {[0, 1, 2, 3].map((column) => (
                <div className="ox-v1-skeleton-col" key={column}>
                  <span className="ox-v1-skeleton ox-v1-skeleton--line ox-v1-skeleton--short" />
                  <span className="ox-v1-skeleton ox-v1-skeleton--card" />
                  <span className="ox-v1-skeleton ox-v1-skeleton--card" />
                </div>
              ))}
            </div>
          </div>
        ) : filtered.length === 0 ? (
          <div className="ox-empty" role="status">
            <Icon name="folder" size={30} />
            <h2>{tasks.length === 0 ? 'No tasks yet' : 'No tasks match these filters'}</h2>
            <p>
              {tasks.length === 0
                ? 'Create the first task for this workspace. It is saved through the Rust backend.'
                : `Try another ${areaFieldLabel.toLowerCase()} or assignee, or clear the filters to see all workspace tasks.`}
            </p>
            {tasks.length === 0 ? (
              <button
                type="button"
                className="ox-btn ox-btn--primary"
                onClick={() => setCreateDialog({ open: true, status: 'todo' })}
                disabled={saving}
              >
                <Icon name="plus" size={18} />
                New task
              </button>
            ) : hasFilters && (
              <button type="button" className="ox-btn ox-btn--outline" onClick={clearFilters}>
                Clear filters
              </button>
            )}
          </div>
        ) : view === 'board' ? (
          <div className="ox-board" role="group" aria-label={title}>
            {COLUMNS.map((column) => {
              const columnTasks = filtered.filter((task) => task.status === column.id);
              return (
                <section
                  key={column.id}
                  className={`ox-col ${column.id === 'progress' ? 'is-tinted' : ''}`}
                  aria-labelledby={`ox-backend-col-${column.id}`}
                >
                  <header className="ox-col-head">
                    <div className="ox-col-title">
                      <h2 id={`ox-backend-col-${column.id}`}>{column.label}</h2>
                      <span className="ox-count" aria-label={`${columnTasks.length} tasks`}>
                        {columnTasks.length}
                      </span>
                    </div>
                    <MenuButton
                      label={`Options for ${column.label}`}
                      align="right"
                      items={[
                        {
                          label: `Add task to ${column.label}`,
                          icon: 'plus',
                          onSelect: () => setCreateDialog({ open: true, status: column.id }),
                          disabled: saving || tasks === null,
                        },
                        {
                          label: 'Switch to list view',
                          icon: 'list',
                          onSelect: () => setView('list'),
                        },
                        ...(hasFilters
                          ? [{ label: 'Clear filters', icon: 'close' as WorkIconName, onSelect: clearFilters }]
                          : []),
                      ]}
                    />
                  </header>
                  <div className="ox-col-cards">
                    {columnTasks.map((task) => {
                      const isSelected = task.id === selectedId;
                      const agent = task.assignee.kind !== 'human';
                      const badge = actorBadge(task.assignee);
                      return (
                        <article key={task.id} className={`ox-card ${isSelected ? 'is-selected' : ''}`}>
                          <button
                            type="button"
                            className="ox-card-button"
                            aria-pressed={isSelected}
                            onClick={() => selectTask(task.id)}
                          >
                            <span className="ox-card-title">{task.title}</span>
                            <span className="ox-card-desc">{task.description}</span>
                            <span className={`ox-chip ${agent ? 'ox-chip--agent' : ''}`}>{task.area}</span>
                            <span className="ox-card-foot">
                              <span className="ox-card-person">
                                <Avatar actor={task.assignee} size={18} />
                                <span className="ox-card-name">{task.assignee.name}</span>
                                {badge && <span className="ox-badge">{badge}</span>}
                              </span>
                              <span className={`ox-card-due ${task.status === 'done' ? 'is-done' : ''}`}>
                                <Icon name={task.status === 'done' ? 'check-circle' : 'calendar'} size={12} />
                                <span>{(task.status === 'done' ? task.completed ?? 'Completed' : task.due).replace(/^Due /, '').replace(/^Completed /, '')}</span>
                              </span>
                            </span>
                          </button>
                        </article>
                      );
                    })}
                    {columnTasks.length === 0 && <p className="ox-col-empty">No matching tasks in this column.</p>}
                  </div>
                </section>
              );
            })}
          </div>
        ) : (
          <div className="ox-list-wrap">
            <table className="ox-table">
              <caption className="ox-sr">{title} in list view</caption>
              <thead>
                <tr>
                  <th scope="col">Task</th>
                  <th scope="col">Status</th>
                  <th scope="col">Assignee</th>
                  <th scope="col">{areaFieldLabel}</th>
                  <th scope="col">Due</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((task) => {
                  const isSelected = task.id === selectedId;
                  const badge = actorBadge(task.assignee);
                  return (
                    <tr key={task.id} className={isSelected ? 'is-selected' : ''}>
                      <td>
                        <button
                          type="button"
                          className="ox-row-title"
                          aria-pressed={isSelected}
                          onClick={() => selectTask(task.id)}
                        >
                          <span>{task.title}</span>
                          <small>{task.description}</small>
                        </button>
                      </td>
                      <td>
                        <span className={`ox-status-chip ox-status-chip--${task.status}`}>
                          {taskStatusLabel(task.status)}
                        </span>
                      </td>
                      <td>
                        <span className="ox-table-person">
                          <Avatar actor={task.assignee} size={26} />
                          <span>{task.assignee.name}</span>
                          {badge && <span className="ox-badge">{badge}</span>}
                        </span>
                      </td>
                      <td>
                        <span className="ox-chip">{task.area}</span>
                      </td>
                      <td className={task.status === 'done' ? 'ox-done-date' : ''}>
                        {task.status === 'done' ? task.completed ?? 'Completed' : task.due}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </main>

      <aside className="ox-tasks-detail" aria-label="Selected task details">
        {selected ? (
          <>
            <header className="ox-detail-head">
              <div>
                <span className="ox-detail-kicker">TASK</span>
                <h2>{selected.title}</h2>
                <p>{selected.description}</p>
              </div>
              <div className="ox-detail-actions">
                <MenuButton label={`Options for ${selected.title}`} items={detailMenuItems} align="right" />
                <button
                  type="button"
                  className="ox-detail-close"
                  aria-label="Close task details"
                  onClick={() => setSelectedId(null)}
                >
                  <Icon name="close" size={14} />
                </button>
              </div>
            </header>
            <hr className="ox-rule" />
            <dl className="ox-meta">
              <div className="ox-meta-row">
                <dt>
                  <Icon name="flag" size={19} />
                  Status
                </dt>
                <dd>
                  <span className={`ox-status-chip ox-status-chip--${selected.status}`}>
                    {taskStatusLabel(selected.status)}
                  </span>
                </dd>
              </div>
              <div className="ox-meta-row">
                <dt>
                  <Icon name="users" size={19} />
                  Assignee
                </dt>
                <dd>
                  <Avatar actor={selected.assignee} size={30} />
                  <span>{selected.assignee.name}</span>
                  {actorBadge(selected.assignee) && (
                    <span className="ox-badge">{actorBadge(selected.assignee)}</span>
                  )}
                </dd>
              </div>
              <div className="ox-meta-row">
                <dt>
                  <Icon name="users" size={19} />
                  Supervisor
                </dt>
                <dd>
                  <Avatar actor={selected.supervisor} size={30} />
                  <span>{selected.supervisor.name}</span>
                </dd>
              </div>
              <div className="ox-meta-row">
                <dt>
                  <Icon name="layers" size={19} />
                  {areaFieldLabel}
                </dt>
                <dd>
                  <span className="ox-chip">{selected.area}</span>
                </dd>
              </div>
              <div className="ox-meta-row">
                <dt>
                  <Icon name="calendar" size={19} />
                  Due
                </dt>
                <dd>{selected.status === 'done' ? selected.completed ?? 'Completed' : selected.due}</dd>
              </div>
              <div className="ox-meta-row">
                <dt>
                  <Icon name="activity" size={19} />
                  Updated
                </dt>
                <dd>{formatTaskTime(selected.updatedAt)}</dd>
              </div>
            </dl>
            <hr className="ox-rule" />

            <section className="ox-progress" aria-labelledby="ox-backend-progress-heading">
              <div className="ox-section-head">
                <h3 id="ox-backend-progress-heading">Progress</h3>
                <span>{counts?.done ?? 0} of {counts?.total ?? 0} completed</span>
              </div>
              {selected.progress.length ? (
                <ul className="ox-checklist">
                  {selected.progress.map((item) => (
                    <li key={item.id}>
                      <label className="ox-check">
                        <input
                          type="checkbox"
                          checked={item.done}
                          disabled={saving}
                          onChange={() => toggleProgress(selected.id, item.id)}
                        />
                        <span className="ox-check-box" aria-hidden="true">
                          <Icon name="check" size={13} strokeWidth={2.6} />
                        </span>
                        <span>{item.label}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="ox-muted-note">No checklist items yet.</p>
              )}
            </section>

            <hr className="ox-rule" />

            <section className="ox-activity" aria-labelledby="ox-backend-activity-heading">
              <div className="ox-section-head">
                <h3 id="ox-backend-activity-heading">Activity log</h3>
              </div>
              {selected.activity.length ? (
                <ol className="ox-timeline">
                  {selected.activity.map((item) => (
                    <li key={item.id} className={`ox-timeline-item ox-timeline-item--${item.kind}`}>
                      <span className="ox-timeline-dot" aria-hidden="true" />
                      <div>
                        <p className="ox-activity-title">
                          {item.action ? (
                            <>
                              <strong>{item.actor}</strong> {item.action}
                            </>
                          ) : (
                            <strong>{item.actor}</strong>
                          )}
                        </p>
                        <p className="ox-activity-meta">
                          {formatTaskTime(item.at)}
                          {item.detail ? ` · ${item.detail}` : ''}
                        </p>
                      </div>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="ox-muted-note">No activity recorded yet.</p>
              )}
            </section>

            <p className="ox-form-note" style={{ marginTop: 18 }}>
              Stored in hive/tasks.json through Tauri IPC. No agent process is started from this screen.
            </p>
          </>
        ) : (
          <div className="ox-detail-empty">
            <span className="ox-detail-kicker">TASK</span>
            <h2>No task selected</h2>
            <p>Choose a task from the board or clear the filters to inspect its owner, progress, and activity.</p>
            {hasFilters && (
              <button type="button" className="ox-btn ox-btn--outline" onClick={clearFilters}>
                Clear filters
              </button>
            )}
          </div>
        )}
      </aside>

      {createDialog.open && (
        <TaskCreateDialogBackend
          workspace={workspace}
          areaOptions={defaultAreas}
          assignees={assignees}
          initialStatus={createDialog.status}
          onCreate={createTask}
          onClose={() => setCreateDialog({ open: false, status: 'todo' })}
        />
      )}

      <DemoToast message={notice} onDismiss={() => setNotice('')} />
    </div>
  );
}
