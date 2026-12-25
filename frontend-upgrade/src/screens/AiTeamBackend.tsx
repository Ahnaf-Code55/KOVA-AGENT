import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  AI_AGENT_APPROVALS,
  AI_AGENT_BUDGETS,
  AI_AGENT_PERMISSIONS,
  AI_AGENT_PROVIDERS,
  AI_AGENT_MAX_DEVICE,
  AI_AGENT_MAX_NAME,
  AI_AGENT_MAX_ROLE,
  createAgentRecord,
  defaultDepartment,
  departmentOptions,
  extractWorkspaceAgents,
  formatAgentTime,
  isAiAgentRecord,
  tasksForAgent,
  toAiAgentInput,
  updateAgentRecord,
} from '../aiTeam';
import type {
  AiAgentApproval,
  AiAgentBudget,
  AiAgentFormPatch,
  AiAgentPatch,
  AiAgentPermission,
  AiAgentRecord,
} from '../aiTeam';
import { extractWorkspaceTasks, taskStatusLabel } from '../tasks';
import type { TaskRecord } from '../tasks';
import {
  HISTORY_LIST_LIMIT,
  parseHistoryRow,
  parseHistoryRows,
  validateHistoryAgentId,
  validateHistoryText,
  validateHistoryWorkspaceId,
} from '../sessionHistory';
import type { HistoryRow } from '../sessionHistory';
import { createRequestGate } from '../governorEvals';
import { AgentMark, Icon, type WorkIconName } from './work-icons';
import { DemoTag, DemoToast, MenuButton, useTransientNotice, WorkDialog } from './work-ui';
import './work.css';
import './work-v1.css';

type Workspace = 'company' | 'personal';
type AgentTab = 'conversation' | 'tasks' | 'activity' | 'memory';

type AgentActivityView = {
  id: string;
  actor: string;
  action: string;
  at: number;
  detail?: string;
  kind: 'human' | 'agent' | 'system';
};

const TABS: { id: AgentTab; label: string; icon: WorkIconName }[] = [
  { id: 'conversation', label: 'Conversation', icon: 'message' },
  { id: 'tasks', label: 'Tasks', icon: 'check-square' },
  { id: 'activity', label: 'Activity', icon: 'activity' },
  { id: 'memory', label: 'Memory', icon: 'database' },
];

function statusClass(status: string): string {
  return status.toLowerCase().replace(/\s+/g, '-');
}

function AgentGlyph({
  agent,
  size = 34,
}: {
  agent: Pick<AiAgentRecord, 'kind' | 'icon'>;
  size?: number;
}) {
  if (agent.kind === 'orchestrator') {
    return <AgentMark size={size} variant="x" />;
  }
  if (agent.kind === 'assistant') {
    return <AgentMark size={size} variant="assistant" />;
  }
  return (
    <span
      className="ox-team-glyph"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <Icon
        name={(agent.icon === 'brand' ? 'sparkle' : agent.icon) as WorkIconName}
        size={Math.round(size * 0.64)}
      />
    </span>
  );
}

function AgentFormDialogBackend({
  mode,
  workspace,
  department,
  agent,
  onSave,
  onClose,
}: {
  mode: 'create' | 'edit';
  workspace: Workspace;
  department: string;
  agent?: AiAgentRecord;
  onSave: (patch: AiAgentFormPatch) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(mode === 'edit' && agent ? agent.name : '');
  const [role, setRole] = useState(
    mode === 'edit' && agent
      ? agent.role
      : workspace === 'company'
        ? `${department} specialist agent`
        : 'Personal specialist agent',
  );
  const [provider, setProvider] = useState(agent?.provider ?? AI_AGENT_PROVIDERS[0]);
  const [device, setDevice] = useState(agent?.device ?? 'My workstation');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const providerOptions = useMemo(() => {
    const options: string[] = [...AI_AGENT_PROVIDERS];
    if (provider && !options.includes(provider)) options.push(provider);
    return options;
  }, [provider]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const cleanName = name.trim();
    const cleanRole = role.trim();
    const cleanProvider = provider.trim();
    const cleanDevice = device.trim();
    if (!cleanName) {
      setError('Enter an agent name.');
      return;
    }
    if (Array.from(cleanName).length > AI_AGENT_MAX_NAME) {
      setError(`Agent name must be ${AI_AGENT_MAX_NAME} characters or fewer.`);
      return;
    }
    if (!cleanRole) {
      setError('Enter a role for the agent.');
      return;
    }
    if (Array.from(cleanRole).length > AI_AGENT_MAX_ROLE) {
      setError(`Agent role must be ${AI_AGENT_MAX_ROLE} characters or fewer.`);
      return;
    }
    if (!cleanProvider) {
      setError('Choose a provider label.');
      return;
    }
    if (!cleanDevice) {
      setError('Enter a device label.');
      return;
    }
    if (Array.from(cleanDevice).length > AI_AGENT_MAX_DEVICE) {
      setError(`Device label must be ${AI_AGENT_MAX_DEVICE} characters or fewer.`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onSave({
        name: cleanName,
        role: cleanRole,
        provider: cleanProvider,
        device: cleanDevice,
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
      title={mode === 'create' ? 'Create agent' : `Edit ${agent?.name ?? 'agent'}`}
      description="Saved to the workspace AI team database through the Rust backend. No agent process is launched."
      onClose={busy ? () => {} : onClose}
    >
      <form className="ox-form" onSubmit={submit} noValidate>
        <div className="ox-field ox-field--full">
          <label htmlFor="ox-backend-agent-name">Display name</label>
          <input
            id="ox-backend-agent-name"
            value={name}
            maxLength={AI_AGENT_MAX_NAME}
            disabled={busy}
            onChange={(event) => {
              setName(event.target.value);
              if (error) setError('');
            }}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? 'ox-backend-agent-form-error' : undefined}
            placeholder={mode === 'create' ? 'e.g. Scribe' : ''}
            autoComplete="off"
          />
          {error && (
            <p id="ox-backend-agent-form-error" className="ox-field-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="ox-field ox-field--full">
          <label htmlFor="ox-backend-agent-role">Role</label>
          <input
            id="ox-backend-agent-role"
            value={role}
            maxLength={AI_AGENT_MAX_ROLE}
            disabled={busy}
            onChange={(event) => setRole(event.target.value)}
            placeholder="What is this agent responsible for?"
            autoComplete="off"
          />
        </div>
        <div className="ox-field">
          <label htmlFor="ox-backend-agent-provider">Provider label</label>
          <select
            id="ox-backend-agent-provider"
            value={provider}
            disabled={busy}
            onChange={(event) => setProvider(event.target.value)}
          >
            {providerOptions.map((option) => (
              <option key={option}>{option}</option>
            ))}
          </select>
        </div>
        <div className="ox-field">
          <label htmlFor="ox-backend-agent-device">Device label</label>
          <input
            id="ox-backend-agent-device"
            value={device}
            maxLength={AI_AGENT_MAX_DEVICE}
            disabled={busy}
            onChange={(event) => setDevice(event.target.value)}
            autoComplete="off"
          />
        </div>
        <p className="ox-form-note ox-field--full">
          {workspace === 'company'
            ? `Saved under ${department} in this workspace's AI team roster. Provider and device are labels only.`
            : 'Saved in your personal workspace AI team roster. Nothing is shared with the company workspace.'}
        </p>
        <div className="ox-form-actions ox-field--full">
          <button type="button" className="ox-btn ox-btn--ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="submit"
            className="ox-btn ox-btn--primary"
            disabled={busy || !name.trim() || !role.trim()}
          >
            {busy ? 'Saving…' : mode === 'create' ? 'Create agent' : 'Save changes'}
          </button>
        </div>
      </form>
    </WorkDialog>
  );
}

function AgentSessionHistory({
  workspaceId,
  agentId,
  agentName,
}: {
  workspaceId: string;
  agentId: string;
  agentName: string;
}) {
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const gate = useRef(createRequestGate());

  useEffect(() => () => { gate.current.invalidate(); }, []);

  useEffect(() => {
    let cleanWorkspace: string;
    let cleanAgent: string;
    try {
      cleanWorkspace = validateHistoryWorkspaceId(workspaceId);
      cleanAgent = validateHistoryAgentId(agentId);
    } catch (reason) {
      setRows([]);
      setError(String(reason));
      return;
    }
    const token = gate.current.next();
    setRows(null);
    setError('');
    setNotice('');
    invoke<unknown>('history_list', {
      workspaceId: cleanWorkspace,
      agentId: cleanAgent,
      limit: HISTORY_LIST_LIMIT,
    }).then(raw => {
      if (!gate.current.isCurrent(token)) return;
      setRows(parseHistoryRows(raw, cleanWorkspace, HISTORY_LIST_LIMIT));
    }, reason => {
      if (!gate.current.isCurrent(token)) return;
      setRows([]);
      setError(`Could not load session history: ${String(reason)}`);
    });
    return () => { gate.current.invalidate(); };
  }, [workspaceId, agentId, revision]);

  async function addEntry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError('');
    setNotice('');
    let cleanWorkspace: string;
    let cleanAgent: string;
    let cleanText: string;
    try {
      cleanWorkspace = validateHistoryWorkspaceId(workspaceId);
      cleanAgent = validateHistoryAgentId(agentId);
      cleanText = validateHistoryText(text);
    } catch (reason) {
      setError(String(reason));
      return;
    }
    const token = gate.current.next();
    setBusy(true);
    try {
      const raw = await invoke<unknown>('history_add', {
        workspaceId: cleanWorkspace,
        agentId: cleanAgent,
        text: cleanText,
      });
      const row = parseHistoryRow(raw, cleanWorkspace);
      if (!gate.current.isCurrent(token)) return;
      setRows(previous => [row, ...(previous ?? [])].slice(0, HISTORY_LIST_LIMIT));
      setText('');
      setNotice(`Saved session history for ${agentName} in workspace ${cleanWorkspace}.`);
    } catch (reason) {
      if (gate.current.isCurrent(token)) setError(`Could not save session history: ${String(reason)}`);
    } finally {
      setBusy(false);
    }
  }

  return <section aria-label={`Session history for ${agentName}`}>
    <div className="ox-tab-head">
      <div>
        <h2>Session history</h2>
        <p>Workspace-scoped command history stored in the local SQLite database for {agentName}.</p>
      </div>
      {rows && <span className="ox-badge">{rows.length} {rows.length === 1 ? 'entry' : 'entries'}</span>}
    </div>
    <form className="ox-form" onSubmit={addEntry} noValidate>
      <div className="ox-field ox-field--full">
        <label htmlFor="ox-backend-history-text">Add session history entry</label>
        <textarea
          id="ox-backend-history-text"
          rows={2}
          maxLength={8192}
          value={text}
          disabled={busy}
          placeholder="Record a command, prompt or session note for this agent…"
          onChange={event => { setText(event.target.value); setError(''); setNotice(''); }}
        />
      </div>
      <div className="ox-form-actions">
        <button type="submit" className="ox-btn ox-btn--primary" disabled={busy || !text.trim()}>
          <Icon name="plus" size={16} />
          {busy ? 'Saving…' : 'Save entry'}
        </button>
      </div>
    </form>
    {notice && <p role="status" className="ox-form-note">{notice}</p>}
    {error && <div role="alert"><p>{error}</p>
      <button type="button" className="ox-btn ox-btn--outline" disabled={busy} onClick={() => setRevision(value => value + 1)}>Retry history</button>
    </div>}
    {rows === null
      ? <p role="status">Loading session history…</p>
      : rows.length
        ? <ol className="ox-timeline ox-timeline--roomy">
            {rows.map(row => <li key={row.id} className="ox-timeline-item ox-timeline-item--system">
              <span className="ox-timeline-dot" aria-hidden="true" />
              <div>
                <p className="ox-activity-title"><strong>{row.agentId}</strong> · {row.text}</p>
                <p className="ox-activity-meta">{formatAgentTime(row.createdAt)} · workspace {row.workspaceId}</p>
              </div>
            </li>)}
          </ol>
        : <div className="ox-tab-empty">
            <Icon name="list" size={28} />
            <h3>No session history yet</h3>
            <p>Entries saved for {agentName} in this workspace will appear here.</p>
          </div>}
  </section>;
}

/** Tauri-backed AI Team screen. Browser preview uses the demo screen. */
export default function AiTeamBackend({
  workspace,
  workspaceId,
  onOpenTasks,
  conversationsOnly = false,
}: {
  workspace: Workspace;
  workspaceId: string | null;
  onOpenTasks?: (workspace: Workspace) => void;
  conversationsOnly?: boolean;
}) {
  const isCompany = workspace === 'company';
  const [agents, setAgents] = useState<AiAgentRecord[] | null>(null);
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [revision, setRevision] = useState(0);
  const [department, setDepartment] = useState(() => defaultDepartment(workspace));
  const [selectedId, setSelectedId] = useState('');
  const [activeTab, setActiveTab] = useState<AgentTab>('conversation');
  const [dialog, setDialog] = useState<'create' | 'edit' | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useTransientNotice();
  const loadGate = useRef(createRequestGate());
  const workspaceRef = useRef(workspaceId);
  workspaceRef.current = workspaceId;
  const tabListRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!workspaceId) {
      setAgents(null);
      setTasks([]);
      setLoading(false);
      setError('');
      setActionError('');
      setSelectedId('');
      setDepartment(defaultDepartment(workspace));
      setActiveTab('conversation');
      setDialog(null);
      setReviewOpen(false);
      setSaving(false);
      return;
    }
    const gate = loadGate.current;
    const token = gate.next();
    const defaultDept = defaultDepartment(workspace);
    setAgents(null);
    setTasks([]);
    setLoading(true);
    setError('');
    setActionError('');
    setSelectedId('');
    setDepartment(defaultDept);
    setActiveTab('conversation');
    setDialog(null);
    setReviewOpen(false);
    setSaving(false);
    Promise.all([
      invoke<unknown>('ai_team_list', { workspaceId }),
      invoke<unknown>('hive_read_tasks'),
    ]).then(([agentsRaw, tasksRaw]) => {
      if (!gate.isCurrent(token)) return;
      const loadedAgents = extractWorkspaceAgents(agentsRaw, workspaceId);
      const loadedTasks = extractWorkspaceTasks(tasksRaw, workspaceId);
      setAgents(loadedAgents);
      setTasks(loadedTasks);
      const defaultTeam = loadedAgents.filter((agent) => agent.department === defaultDept);
      const fallbackAgent = loadedAgents[0];
      const initial = defaultTeam.find((agent) => agent.kind === 'orchestrator') ??
        defaultTeam[0] ??
        fallbackAgent;
      if (initial) {
        setDepartment(initial.department);
        setSelectedId(initial.id);
      } else {
        setSelectedId('');
      }
    }).catch((reason) => {
      if (!gate.isCurrent(token)) return;
      setAgents([]);
      setTasks([]);
      setError(String(reason));
    }).finally(() => {
      if (gate.isCurrent(token)) setLoading(false);
    });
    return () => { gate.invalidate(); };
  }, [workspaceId, workspace, revision]);

  useEffect(() => () => {
    loadGate.current.invalidate();
  }, []);

  const scopedAgents = useMemo(
    () => (agents === null ? null : agents.filter((agent) => agent.workspaceId === workspaceId)),
    [agents, workspaceId],
  );
  const departments = useMemo(
    () => departmentOptions(workspace, scopedAgents ?? []),
    [workspace, scopedAgents],
  );

  useEffect(() => {
    if (!departments.includes(department)) setDepartment(departments[0]);
  }, [departments, department]);

  const team = useMemo(
    () => (scopedAgents ?? []).filter((agent) => agent.department === department),
    [scopedAgents, department],
  );
  const selected = useMemo(
    () => team.find((agent) => agent.id === selectedId) ?? team[0] ?? null,
    [team, selectedId],
  );
  const agentTasks = useMemo(
    () => (selected ? tasksForAgent(selected, tasks) : []),
    [selected, tasks],
  );
  const agentActivity = useMemo<AgentActivityView[]>(() => {
    if (!selected) return [];
    const items: AgentActivityView[] = [{
      id: `agent-updated-${selected.id}`,
      actor: 'Workspace AI team',
      action: `saved ${selected.name}'s profile`,
      at: selected.updatedAt,
      detail: `${selected.department} · ${selected.provider} · ${selected.device}`,
      kind: 'system',
    }];
    for (const task of agentTasks) {
      for (const entry of task.activity) {
        items.push({
          id: `${task.id}-${entry.id}`,
          actor: entry.actor,
          action: entry.action,
          at: entry.at,
          detail: entry.detail ? `${task.title} · ${entry.detail}` : task.title,
          kind: entry.kind,
        });
      }
    }
    return items.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id)).slice(0, 50);
  }, [selected, agentTasks]);

  const groups = useMemo(() => {
    const definitions: { id: string; label: string; items: AiAgentRecord[] }[] = [
      { id: 'orchestrator', label: 'ORCHESTRATOR', items: team.filter((agent) => agent.kind === 'orchestrator') },
      { id: 'managers', label: 'MANAGERS', items: team.filter((agent) => agent.kind === 'manager') },
    ];
    if (!isCompany) {
      definitions.push({
        id: 'assistant',
        label: 'PERSONAL ASSISTANT',
        items: team.filter((agent) => agent.kind === 'assistant'),
      });
    } else if (team.some((agent) => agent.kind === 'assistant')) {
      definitions.push({
        id: 'assistant',
        label: 'ASSISTANTS',
        items: team.filter((agent) => agent.kind === 'assistant'),
      });
    }
    definitions.push({
      id: 'employees',
      label: isCompany ? 'EMPLOYEES' : 'SPECIALISTS',
      items: team.filter((agent) => agent.kind === 'employee'),
    });
    return definitions;
  }, [team, isCompany]);

  function refresh() {
    if (saving) return;
    setNotice('');
    setActionError('');
    setRevision((value) => value + 1);
  }

  function selectAgent(id: string) {
    setSelectedId(id);
    setActiveTab('conversation');
    setActionError('');
  }

  function changeDepartment(nextDepartment: string) {
    setDepartment(nextDepartment);
    const nextTeam = (scopedAgents ?? []).filter((agent) => agent.department === nextDepartment);
    const nextAgent = nextTeam.find((agent) => agent.kind === 'orchestrator') ?? nextTeam[0];
    setSelectedId(nextAgent?.id ?? '');
    setActiveTab('conversation');
    setActionError('');
  }

  function openTasks() {
    if (onOpenTasks) {
      onOpenTasks(workspace);
    } else {
      setNotice('Open the Tasks screen from navigation to view workspace tasks.');
    }
  }

  async function saveAgentRecord(
    nextAgent: AiAgentRecord,
    successNotice: string,
  ): Promise<AiAgentRecord> {
    if (!workspaceId) throw new Error('Connect a workspace before saving AI team agents.');
    const activeWorkspace = workspaceId;
    setSaving(true);
    setActionError('');
    try {
      const result = await invoke<unknown>('ai_team_upsert', {
        workspaceId: activeWorkspace,
        agent: toAiAgentInput(nextAgent),
      });
      if (
        !isAiAgentRecord(result) ||
        result.workspaceId !== activeWorkspace ||
        result.id !== nextAgent.id
      ) {
        throw new Error('The backend returned a malformed AI team agent.');
      }
      if (workspaceRef.current !== activeWorkspace) return result;
      setAgents((current) => [
        result,
        ...(current ?? []).filter((agent) => agent.id !== result.id),
      ].sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name) || a.id.localeCompare(b.id)));
      setNotice(successNotice);
      return result;
    } catch (reason) {
      if (workspaceRef.current === activeWorkspace) setActionError(String(reason));
      throw reason;
    } finally {
      if (workspaceRef.current === activeWorkspace) setSaving(false);
    }
  }

  async function createAgent(patch: AiAgentFormPatch) {
    if (!workspaceId) throw new Error('Connect a workspace before saving AI team agents.');
    if (saving) throw new Error('Another AI team update is still saving.');
    const record = createAgentRecord(
      workspaceId,
      {
        ...patch,
        workspace,
        department: isCompany ? department : 'Personal',
      },
      Date.now(),
      (scopedAgents ?? []).map((agent) => agent.id),
    );
    const saved = await saveAgentRecord(
      record,
      `Created ${record.name} in the workspace AI team.`,
    );
    setSelectedId(saved.id);
    setActiveTab('conversation');
    setDepartment(saved.department);
  }

  async function editAgent(patch: AiAgentFormPatch) {
    if (!selected) throw new Error('The agent could not be found.');
    if (saving) throw new Error('Another AI team update is still saving.');
    const next = updateAgentRecord(selected, patch, Date.now());
    const saved = await saveAgentRecord(next, `Updated ${next.name}.`);
    setSelectedId(saved.id);
  }

  function changeSetting(patch: AiAgentPatch, successNotice: string) {
    if (!selected || !workspaceId || saving) return;
    let next: AiAgentRecord;
    try {
      next = updateAgentRecord(selected, patch, Date.now());
    } catch (reason) {
      setActionError(String(reason));
      return;
    }
    // saveAgentRecord sets actionError itself; still surface any rejection it could not.
    void saveAgentRecord(next, successNotice).catch((reason) => setActionError(String(reason)));
  }

  function clearMemory() {
    if (!selected || saving) return;
    changeSetting(
      { memory: [] },
      `Cleared ${selected.name}'s workspace agent memory.`,
    );
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const currentIndex = TABS.findIndex((tab) => tab.id === activeTab);
    let nextIndex = currentIndex;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % TABS.length;
    else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + TABS.length) % TABS.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = TABS.length - 1;
    else return;
    event.preventDefault();
    const nextTab = TABS[nextIndex];
    setActiveTab(nextTab.id);
    tabListRef.current?.querySelector<HTMLButtonElement>(`#ox-backend-tab-${nextTab.id}`)?.focus();
  }

  if (!workspaceId) {
    return <main className="kova-diagnostics">
      <p role="status">Connect a workspace in Workspace settings to load the AI team.</p>
    </main>;
  }

  const headerMenu = selected
    ? [
        {
          label: 'Open tasks tab',
          icon: 'check-square' as WorkIconName,
          onSelect: () => setActiveTab('tasks'),
        },
        {
          label: 'Refresh AI team',
          icon: 'activity' as WorkIconName,
          onSelect: refresh,
          disabled: saving,
        },
        ...(selected.memory.length
          ? [{
              label: 'Clear agent memory',
              icon: 'trash' as WorkIconName,
              onSelect: clearMemory,
              danger: true,
              disabled: saving,
            }]
          : []),
      ]
    : [];

  return (
    <div className="ox-screen ox-v1 ox-ai" data-workspace={workspace} data-screen="ai-team">
      <aside className="ox-ai-side" aria-label={isCompany ? 'AI organization directory' : 'Personal AI directory'}>
        <div className="ox-side-head">
          <h1>AI organization</h1>
          <p>{isCompany ? 'Company AI team and agents' : 'Your private AI team and assistant'}</p>
        </div>
        <hr className="ox-rule" />

        {isCompany ? (
          <>
            <h2 className="ox-side-label">DEPARTMENT</h2>
            <label className="ox-dept-select">
              <span className="ox-sr">Department</span>
              <Icon name="code" size={20} />
              <select
                value={department}
                disabled={loading || saving || agents === null}
                onChange={(event) => changeDepartment(event.target.value)}
              >
                {departments.map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
              <Icon name="chevron-down" size={18} className="ox-select-chevron" />
            </label>
          </>
        ) : (
          <>
            <h2 className="ox-side-label">WORKSPACE</h2>
            <div className="ox-scope-pill">
              <Icon name="user" size={20} />
              <span>Personal workspace</span>
              <span className="ox-scope-private">Private</span>
            </div>
          </>
        )}

        <hr className="ox-rule" />

        {groups.map((group) => (
          <section key={group.id} className="ox-team-group" aria-label={group.label.toLowerCase()}>
            <h2 className="ox-side-label">{group.label}</h2>
            {group.items.length === 0 ? (
              <p className="ox-team-empty">None added yet.</p>
            ) : (
              <div className="ox-team-list">
                {group.items.map((agent) => {
                  const isSelected = agent.id === selected?.id;
                  return (
                    <button
                      key={agent.id}
                      type="button"
                      className={`ox-agent-item ${isSelected ? 'is-active' : ''}`}
                      aria-pressed={isSelected}
                      onClick={() => selectAgent(agent.id)}
                    >
                      <AgentGlyph agent={agent} size={34} />
                      <span className="ox-agent-item-body">
                        <span className="ox-agent-item-name">
                          <strong>{agent.name}</strong>
                          <span className="ox-badge">AI</span>
                        </span>
                        <span className="ox-agent-item-role">{agent.role}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            {group.id !== 'employees' && <hr className="ox-rule ox-rule--soft" />}
          </section>
        ))}

        <hr className="ox-rule" />
        <button
          type="button"
          className="ox-create-agent"
          onClick={() => setDialog('create')}
          disabled={loading || saving || agents === null}
        >
          <Icon name="plus" size={19} />
          Create agent
        </button>
        <p className="ox-side-note">
          <DemoTag>Rust backend</DemoTag>
          Workspace-scoped · {scopedAgents?.length ?? 0} agent{scopedAgents?.length === 1 ? '' : 's'}
        </p>
      </aside>

      <main className="ox-ai-main">
        {actionError && (
          <div className="ox-loading" role="alert">
            <span>AI team update failed: {actionError}</span>
          </div>
        )}
        {saving && (
          <div className="ox-loading" role="status" aria-live="polite">
            <span className="ox-spinner" aria-hidden="true" />
            Saving to the workspace AI team…
          </div>
        )}

        {error ? (
          <div className="ox-empty" role="alert">
            <Icon name="flag" size={30} />
            <h2>Could not load the AI team</h2>
            <p>{error}</p>
            <button type="button" className="ox-btn ox-btn--outline" onClick={refresh}>
              Retry
            </button>
          </div>
        ) : scopedAgents === null ? (
          <div className="ox-v1-loading" role="status" aria-live="polite">
            <p className="ox-v1-loading-label">Loading workspace AI team…</p>
            <div className="ox-v1-skeleton-stack" aria-hidden="true">
              <span className="ox-v1-skeleton ox-v1-skeleton--hero" />
              <div className="ox-v1-skeleton-tabs">
                {[0, 1, 2, 3].map((tab) => (
                  <span className="ox-v1-skeleton ox-v1-skeleton--tab" key={tab} />
                ))}
              </div>
              <div className="ox-v1-skeleton-panel">
                <span className="ox-v1-skeleton ox-v1-skeleton--line ox-v1-skeleton--short" />
                <span className="ox-v1-skeleton ox-v1-skeleton--bubble ox-v1-skeleton--medium" />
                <span className="ox-v1-skeleton ox-v1-skeleton--line" />
              </div>
            </div>
          </div>
        ) : selected ? (
          <>
            <header className="ox-agent-head">
              <AgentGlyph agent={selected} size={54} />
              <div className="ox-agent-title">
                <div className="ox-agent-name-row">
                  <h1>{selected.name}</h1>
                  <span className="ox-badge ox-badge--lg">AI</span>
                </div>
                <p>
                  {selected.role}
                  {!isCompany ? ' · Personal workspace' : ` · ${selected.department}`}
                </p>
              </div>
              <div className="ox-agent-head-actions">
                <span className={`ox-status ox-status--${statusClass(selected.status)}`}>
                  <span className="ox-status-dot" aria-hidden="true" />
                  {selected.status}
                </span>
                <MenuButton label={`Options for ${selected.name}`} items={headerMenu} />
              </div>
            </header>

            {!conversationsOnly && <div
              className="ox-tabs"
              role="tablist"
              aria-label={`${selected.name} views`}
              ref={tabListRef}
              onKeyDown={onTabKeyDown}
            >
              {TABS.map((tab) => {
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    id={`ox-backend-tab-${tab.id}`}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    aria-controls={`ox-backend-panel-${tab.id}`}
                    tabIndex={isActive ? 0 : -1}
                    className={`ox-tab ${isActive ? 'is-active' : ''}`}
                    onClick={() => setActiveTab(tab.id)}
                  >
                    <Icon name={tab.icon} size={20} />
                    {tab.label}
                  </button>
                );
              })}
            </div>}

            <div
              className={`ox-tab-panel ${activeTab === 'conversation' ? 'ox-tab-panel--conversation' : ''}`}
              id={`ox-backend-panel-${activeTab}`}
              role={conversationsOnly ? 'region' : 'tabpanel'}
              aria-label={conversationsOnly ? 'Agent conversation' : undefined}
              aria-labelledby={conversationsOnly ? undefined : `ox-backend-tab-${activeTab}`}
            >
              {activeTab === 'conversation' && (
                <div className="ox-thread">
                  <div className="ox-msg ox-msg--agent">
                    <AgentGlyph agent={selected} size={44} />
                    <div className="ox-msg-body">
                      <div className="ox-msg-by">
                        <strong>{selected.name}</strong>
                        <span className="ox-badge">AI</span>
                        <time>{formatAgentTime(selected.updatedAt)}</time>
                      </div>
                      <p className="ox-msg-text">
                        {selected.role} in {selected.department}. Provider label: {selected.provider};
                        device label: {selected.device}.
                      </p>
                    </div>
                  </div>

                  <div className="ox-reply-block">
                    <div className="ox-table-wrap">
                      <table className="ox-delegation">
                        <caption className="ox-sr">Workspace tasks assigned to {selected.name}</caption>
                        <thead>
                          <tr>
                            <th scope="col">Task</th>
                            <th scope="col">Area</th>
                            <th scope="col">Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {agentTasks.length ? agentTasks.slice(0, 5).map((task) => (
                            <tr key={task.id}>
                              <td>
                                <span className="ox-delegation-agent">
                                  <Icon name="check-square" size={20} />
                                  <strong>{task.title}</strong>
                                </span>
                              </td>
                              <td>{task.area}</td>
                              <td>
                                <span className={`ox-status-chip ox-status-chip--${task.status}`}>
                                  {taskStatusLabel(task.status)}
                                </span>
                              </td>
                            </tr>
                          )) : (
                            <tr>
                              <td colSpan={3}>No workspace tasks are assigned to this agent yet.</td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>

                    <div className="ox-reply-actions">
                      <button
                        type="button"
                        className="ox-btn ox-btn--primary"
                        onClick={() => setReviewOpen(true)}
                      >
                        <Icon name="play" size={18} />
                        {selected.actionLabel}
                      </button>
                      <button
                        type="button"
                        className="ox-btn ox-btn--outline"
                        onClick={openTasks}
                      >
                        <Icon name="external" size={18} />
                        Open in Tasks
                      </button>
                    </div>

                    <p className="ox-form-note" style={{ marginTop: 12 }}>
                      Roster, settings and assigned tasks come from the workspace Rust backend.
                      Session history is connected below; live agent chat and execution are not connected from this screen.
                    </p>
                    <AgentSessionHistory
                      workspaceId={workspaceId}
                      agentId={selected.id}
                      agentName={selected.name}
                    />
                  </div>
                </div>
              )}

              {activeTab === 'tasks' && (
                <div className="ox-tab-content">
                  <div className="ox-tab-head">
                    <div>
                      <h2>Tasks for {selected.name}</h2>
                      <p>Workspace tasks assigned to this agent in the Rust task store.</p>
                    </div>
                    <button type="button" className="ox-btn ox-btn--outline" onClick={openTasks}>
                      <Icon name="external" size={17} />
                      Open in Tasks
                    </button>
                  </div>
                  {agentTasks.length ? (
                    <ul className="ox-agent-tasks">
                      {agentTasks.map((task) => (
                        <li key={task.id} className="ox-agent-task">
                          <div>
                            <strong>{task.title}</strong>
                            <p>{task.area} · {task.description}</p>
                          </div>
                          <span className={`ox-status-chip ox-status-chip--${task.status}`}>
                            {taskStatusLabel(task.status)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <div className="ox-tab-empty">
                      <Icon name="check-square" size={28} />
                      <h3>No workspace tasks assigned</h3>
                      <p>
                        Tasks assigned to {selected.name} in this workspace will appear here after they
                        are saved from the Tasks screen.
                      </p>
                    </div>
                  )}
                </div>
              )}

              {activeTab === 'activity' && (
                <div className="ox-tab-content">
                  <div className="ox-tab-head">
                    <div>
                      <h2>Activity for {selected.name}</h2>
                      <p>Workspace task history and saved roster metadata.</p>
                    </div>
                  </div>
                  <ol className="ox-timeline ox-timeline--roomy">
                    {agentActivity.map((item) => (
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
                            {formatAgentTime(item.at)}
                            {item.detail ? ` · ${item.detail}` : ''}
                          </p>
                        </div>
                      </li>
                    ))}
                  </ol>
                </div>
              )}

              {activeTab === 'memory' && (
                <div className="ox-tab-content">
                  <div className="ox-tab-head">
                    <div>
                      <h2>Workspace memory for {selected.name}</h2>
                      <p>Saved on the agent record in this workspace's AI team database.</p>
                    </div>
                    {selected.memory.length > 0 && (
                      <button
                        type="button"
                        className="ox-btn ox-btn--outline"
                        onClick={clearMemory}
                        disabled={saving}
                      >
                        <Icon name="trash" size={16} />
                        Clear memory
                      </button>
                    )}
                  </div>
                  {selected.memory.length ? (
                    <dl className="ox-memory-list">
                      {selected.memory.map((item) => (
                        <div key={item.id} className="ox-memory-item">
                          <dt>{item.label}</dt>
                          <dd>{item.value}</dd>
                        </div>
                      ))}
                    </dl>
                  ) : (
                    <div className="ox-tab-empty">
                      <Icon name="database" size={28} />
                      <h3>No workspace memory stored</h3>
                      <p>
                        {selected.name} has no saved memory entries in this workspace right now.
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="ox-tab-empty">
            <Icon name="users" size={30} />
            <h2>{scopedAgents.length === 0 ? 'No agents yet' : 'No agents in this department'}</h2>
            <p>
              {scopedAgents.length === 0
                ? 'Create the first agent for this workspace. The roster is saved through the Rust backend.'
                : `Create an agent in ${department}, or choose another department to see its AI team.`}
            </p>
            <button
              type="button"
              className="ox-btn ox-btn--primary"
              onClick={() => setDialog('create')}
              disabled={saving}
            >
              <Icon name="plus" size={18} />
              Create agent
            </button>
          </div>
        )}
      </main>

      <aside className="ox-ai-settings" aria-label="Agent settings">
        {selected && (
          <>
            <div className="ox-settings-head">
              <h2>Agent settings</h2>
              <p>
                Configure {selected.name} for {isCompany ? selected.department : 'personal use'}
              </p>
            </div>
            <hr className="ox-rule" />
            <dl className="ox-settings-list">
              <div className="ox-setting-row">
                <dt>
                  <Icon name="cube" size={21} />
                  Provider
                </dt>
                <dd className="ox-setting-static">{selected.provider}</dd>
              </div>
              <div className="ox-setting-row">
                <dt>
                  <Icon name="laptop" size={21} />
                  Device
                </dt>
                <dd className="ox-setting-device">
                  <span>
                    {selected.device} · <span className="ox-online-dot" aria-hidden="true" />{' '}
                    {selected.online ? 'Online' : 'Offline'}
                  </span>
                </dd>
              </div>
              <div className="ox-setting-row">
                <dt>
                  <Icon name="shield" size={21} />
                  <label htmlFor="ox-backend-permissions">Permissions</label>
                </dt>
                <dd>
                  <span className="ox-setting-select">
                    <select
                      id="ox-backend-permissions"
                      value={selected.permissions}
                      disabled={saving}
                      onChange={(event) => changeSetting(
                        { permissions: event.target.value as AiAgentPermission },
                        `Saved ${selected.name}'s permissions.`,
                      )}
                    >
                      {AI_AGENT_PERMISSIONS.map((permission) => (
                        <option key={permission}>{permission}</option>
                      ))}
                    </select>
                    <Icon name="chevron-down" size={17} />
                  </span>
                </dd>
              </div>
              <div className="ox-setting-row">
                <dt>
                  <Icon name="wallet" size={21} />
                  <label htmlFor="ox-backend-budget">Budget per run</label>
                </dt>
                <dd>
                  <span className="ox-setting-select">
                    <select
                      id="ox-backend-budget"
                      value={selected.budget}
                      disabled={saving}
                      onChange={(event) => changeSetting(
                        { budget: event.target.value as AiAgentBudget },
                        `Saved ${selected.name}'s budget label.`,
                      )}
                    >
                      {AI_AGENT_BUDGETS.map((budget) => (
                        <option key={budget}>{budget}</option>
                      ))}
                    </select>
                    <Icon name="chevron-down" size={17} />
                  </span>
                </dd>
              </div>
              <div className="ox-setting-row">
                <dt>
                  <Icon name="check-circle" size={21} />
                  <label htmlFor="ox-backend-approvals">Approvals</label>
                </dt>
                <dd>
                  <span className="ox-setting-select">
                    <select
                      id="ox-backend-approvals"
                      value={selected.approvals}
                      disabled={saving}
                      onChange={(event) => changeSetting(
                        { approvals: event.target.value as AiAgentApproval },
                        `Saved ${selected.name}'s approval setting.`,
                      )}
                    >
                      {AI_AGENT_APPROVALS.map((approval) => (
                        <option key={approval}>{approval}</option>
                      ))}
                    </select>
                    <Icon name="chevron-down" size={17} />
                  </span>
                </dd>
              </div>
            </dl>
            <hr className="ox-rule" />
            <button
              type="button"
              className="ox-edit-agent"
              onClick={() => setDialog('edit')}
              disabled={saving}
            >
              <Icon name="pencil" size={18} />
              Edit agent
            </button>
            <p className="ox-settings-note">
              <DemoTag>Rust backend</DemoTag>
              Settings persist to this workspace's AI team database. Provider and device are labels
              only; no process is launched.
            </p>
          </>
        )}
      </aside>

      {reviewOpen && selected && (
        <WorkDialog
          title={selected.actionLabel}
          description="Assigned workspace tasks for review. This does not start an agent run or change tasks."
          onClose={() => setReviewOpen(false)}
        >
          <div className="ox-review">
            {agentTasks.length ? (
              <ul className="ox-review-list">
                {agentTasks.map((task) => (
                  <li key={task.id}>
                    <span className="ox-review-icon">
                      <Icon name="check-square" size={18} />
                    </span>
                    <div>
                      <strong>{task.title}</strong>
                      <p>{task.area} · {task.description}</p>
                    </div>
                    <span className={`ox-status-chip ox-status-chip--${task.status}`}>
                      {taskStatusLabel(task.status)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="ox-form-note">
                No workspace tasks are assigned to {selected.name} yet.
              </p>
            )}
            <p className="ox-form-note">
              Review only reads tasks saved in the workspace task store. No agent process is
              started and no task is modified.
            </p>
            <div className="ox-form-actions">
              <button
                type="button"
                className="ox-btn ox-btn--ghost"
                onClick={() => setReviewOpen(false)}
              >
                Close
              </button>
              <button
                type="button"
                className="ox-btn ox-btn--primary"
                onClick={() => {
                  setReviewOpen(false);
                  openTasks();
                }}
              >
                <Icon name="external" size={18} />
                Open in Tasks
              </button>
            </div>
          </div>
        </WorkDialog>
      )}

      {dialog && (
        <AgentFormDialogBackend
          mode={dialog}
          workspace={workspace}
          department={isCompany ? department : 'Personal'}
          agent={dialog === 'edit' ? selected ?? undefined : undefined}
          onSave={dialog === 'edit' ? editAgent : createAgent}
          onClose={() => setDialog(null)}
        />
      )}

      <DemoToast message={notice} onDismiss={() => setNotice('')} />
    </div>
  );
}
