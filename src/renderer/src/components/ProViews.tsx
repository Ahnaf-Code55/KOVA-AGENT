import { useEffect, useMemo, useState } from 'react';
import { useStore, type Agent } from '@/store/store';
import { MCP_CATALOG } from '@shared/mcpCatalog';
import type { RoutineItem } from './proFeatures';
import { HarnessView } from './HarnessView';

export type ProNavKey =
  | 'home'
  | 'tasks'
  | 'harness'
  | 'inbox'
  | 'automations'
  | 'memory'
  | 'capabilities'
  | 'integrations'
  | 'temps';

type TaskStatus = 'todo' | 'in_progress' | 'review' | 'done';
type TaskPriority = 'high' | 'med' | 'low';

interface KanbanTask {
  id: string;
  title: string;
  owner: string;
  ownerId?: string;
  status: TaskStatus;
  priority?: TaskPriority;
  createdAt?: string;
}

const NEXT_PRIORITY: Record<TaskPriority, TaskPriority> = {
  low: 'med',
  med: 'high',
  high: 'low'
};

const KANBAN_COLS: Array<{ key: TaskStatus; label: string }> = [
  { key: 'todo', label: 'Todo' },
  { key: 'in_progress', label: 'In Progress' },
  { key: 'review', label: 'Review' },
  { key: 'done', label: 'Done' }
];

const NEXT_STATUS: Record<TaskStatus, TaskStatus> = {
  todo: 'in_progress',
  in_progress: 'review',
  review: 'done',
  done: 'todo'
};

function normalizeTaskStatus(raw?: string): TaskStatus {
  const s = (raw || '').toLowerCase();
  if (s === 'in_progress' || s === 'active' || s === 'working') return 'in_progress';
  if (s === 'review' || s === 'blocked' || s === 'waiting') return 'review';
  if (s === 'done' || s === 'completed' || s === 'closed') return 'done';
  return 'todo';
}

interface ProViewProps {
  activeNav: ProNavKey;
  agents: Agent[];
  activeAgent?: Agent;
  onSelectAgent: (id: string) => void;
  onOpenClassicTab: (tab: string) => void;
  onOpenSettings: () => void;
  onGoHome: () => void;
}

export function ProViewPanel({
  activeNav,
  agents,
  activeAgent,
  onSelectAgent,
  onOpenClassicTab,
  onOpenSettings,
  onGoHome
}: ProViewProps) {
  const [taskFilter, setTaskFilter] = useState<'all' | TaskStatus>('all');
  const [hiveTasks, setHiveTasks] = useState<KanbanTask[]>([]);
  const [tasksLoaded, setTasksLoaded] = useState(false);
  const [taskError, setTaskError] = useState<string | null>(null);
  const [quickTask, setQuickTask] = useState('');
  const [dragTaskId, setDragTaskId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<TaskStatus | null>(null);

  const [routines, setRoutines] = useState<RoutineItem[]>([]);
  const [newRoutineName, setNewRoutineName] = useState('');
  const [newRoutineCron, setNewRoutineCron] = useState('0 9 * * *');
  const [newRoutinePrompt, setNewRoutinePrompt] = useState('');

  const [hookStatus, setHookStatus] = useState<{ running: boolean; port: number; url: string; eventCount: number } | null>(null);
  const [hookErr, setHookErr] = useState<string | null>(null);
  const [vaultSecrets, setVaultSecrets] = useState<Array<{ name: string; present: boolean; updatedAt: number }>>([]);
  const [secretName, setSecretName] = useState('');
  const [secretValue, setSecretValue] = useState('');
  const [secretErr, setSecretErr] = useState<string | null>(null);

  const [inboxFilter, setInboxFilter] = useState<'all' | 'asks me' | 'routed' | 'webhooks'>('all');

  const [memAgentId, setMemAgentId] = useState<string>(activeAgent?.id ?? agents[0]?.id ?? '');
  const [memFilter, setMemFilter] = useState<'all' | 'rules' | 'notes' | 'work'>('all');
  const [memQuery, setMemQuery] = useState('');
  const [memText, setMemText] = useState('');
  const [memLoading, setMemLoading] = useState(false);

  const [capTab, setCapTab] = useState<'catalog' | 'installed'>('catalog');
  const [desktopChecks, setDesktopChecks] = useState<
    Record<string, { installed: boolean; doctorOk: boolean; summary?: string; hint?: string; loading?: boolean }>
  >({});
  const [enabledMcps, setEnabledMcps] = useState<Record<string, boolean>>(() => {
    const out: Record<string, boolean> = {};
    for (const m of MCP_CATALOG) out[m.id] = m.tier === 'safe-readonly';
    return out;
  });

  const webhookTriggers = useStore((s) => s.webhookTriggers);
  const enqueueMessage = useStore((s) => s.enqueueMessage);

  // Sync default selected agent for Memory viewer
  useEffect(() => {
    if (!memAgentId && (activeAgent?.id || agents[0]?.id)) {
      setMemAgentId(activeAgent?.id ?? agents[0]?.id ?? '');
    }
  }, [activeAgent?.id, agents, memAgentId]);

  // Load persisted MCP defaults from config
  useEffect(() => {
    let alive = true;
    const cth = window.cth as unknown as {
      getConfig?: () => Promise<{ mcpDefaults?: Record<string, boolean> }>;
    };
    cth?.getConfig?.()
      .then((cfg) => {
        if (!alive || !cfg?.mcpDefaults || typeof cfg.mcpDefaults !== 'object') return;
        setEnabledMcps((prev) => ({ ...prev, ...cfg.mcpDefaults }));
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, []);

  // Load live tasks from Rust hive_read_tasks
  useEffect(() => {
    if (activeNav !== 'tasks') return;
    let alive = true;
    const cth = window.cth as unknown as {
      hiveTasks?: () => Promise<{ tasks?: Array<Record<string, unknown>> }>;
    };
    cth?.hiveTasks?.()
      .then((res) => {
        if (!alive) return;
        const list = Array.isArray(res?.tasks) ? res.tasks : [];
        const normalized: KanbanTask[] = list.map((t, i) => ({
          id: String(t.id ?? `OX-${i + 1}`),
          title: String(t.title ?? t.summary ?? 'Untitled task'),
          owner: String(t.owner ?? t.assignee ?? activeAgent?.name ?? 'Michael'),
          ownerId: typeof t.ownerId === 'string' ? t.ownerId : undefined,
          status: normalizeTaskStatus(typeof t.status === 'string' ? t.status : undefined),
          priority: t.priority === 'high' || t.priority === 'low' ? t.priority : 'med',
          createdAt: typeof t.createdAt === 'string' ? t.createdAt : undefined
        }));
        setHiveTasks(normalized);
        setTasksLoaded(true);
        setTaskError(null);
      })
      .catch(() => {
        if (alive) {
          setTasksLoaded(true);
          setTaskError('Could not load hive tasks.');
        }
      });
    return () => { alive = false; };
  }, [activeNav, activeAgent?.name]);

  // Load real memory.md per selected agent
  useEffect(() => {
    if (activeNav !== 'memory' || !memAgentId) return;
    let alive = true;
    setMemLoading(true);
    const cth = window.cth as unknown as {
      hiveMemory?: (agentId: string) => Promise<string>;
    };
    cth?.hiveMemory?.(memAgentId)
      .then((text) => {
        if (!alive) return;
        setMemText(typeof text === 'string' ? text : '');
        setMemLoading(false);
      })
      .catch(() => {
        if (!alive) return;
        setMemText('');
        setMemLoading(false);
      });
    return () => { alive = false; };
  }, [activeNav, memAgentId]);

  // Load scheduled routines from Rust routines_read
  useEffect(() => {
    if (activeNav !== 'automations') return;
    let alive = true;
    const cth = window.cth as unknown as {
      routinesRead?: () => Promise<{ routines?: RoutineItem[] }>;
    };
    cth?.routinesRead?.()
      .then((res) => {
        if (!alive) return;
        setRoutines(Array.isArray(res?.routines) ? res.routines : []);
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [activeNav]);

  // Load Rust webhook server status & secret vault metadata in Integrations
  useEffect(() => {
    if (activeNav !== 'integrations') return;
    let alive = true;
    const cth = window.cth as unknown as {
      webhookServerStatus?: () => Promise<{ running: boolean; port: number; url: string; eventCount: number }>;
      secretsList?: () => Promise<Array<{ name: string; present: boolean; updatedAt: number }>>;
    };
    cth?.webhookServerStatus?.()
      .then((s) => { if (alive && s) setHookStatus(s); })
      .catch(() => undefined);
    cth?.secretsList?.()
      .then((list) => { if (alive && Array.isArray(list)) setVaultSecrets(list); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [activeNav]);

  const toggleWebhookServer = () => {
    setHookErr(null);
    const cth = window.cth as unknown as {
      webhookServerStart?: (port?: number) => Promise<{ running: boolean; port: number; url: string; eventCount: number }>;
      webhookServerStop?: () => Promise<{ running: boolean; port: number; url: string; eventCount: number }>;
    };
    const fn = hookStatus?.running ? cth?.webhookServerStop : cth?.webhookServerStart;
    if (!fn) {
      setHookErr('Run inside the Rust/Tauri app to start the local webhook server.');
      return;
    }
    fn()
      .then((s) => setHookStatus(s))
      .catch((e) => setHookErr(e instanceof Error ? e.message : String(e)));
  };

  const saveVaultSecret = () => {
    const name = secretName.trim();
    const val = secretValue;
    if (!name || !val) return;
    setSecretErr(null);
    const cth = window.cth as unknown as {
      secretsSet?: (n: string, v: string) => Promise<{ name: string; present: boolean; updatedAt: number }>;
    };
    if (!cth?.secretsSet) {
      setSecretErr('Run inside the Rust/Tauri app to save secrets.');
      return;
    }
    cth.secretsSet(name, val)
      .then((meta) => {
        setSecretName('');
        setSecretValue('');
        setVaultSecrets((prev) => [meta, ...prev.filter((x) => x.name !== meta.name)]);
      })
      .catch((e) => setSecretErr(e instanceof Error ? e.message : String(e)));
  };

  const deleteVaultSecret = (name: string) => {
    const cth = window.cth as unknown as {
      secretsDelete?: (n: string) => Promise<boolean>;
    };
    void cth?.secretsDelete?.(name).then(() => {
      setVaultSecrets((prev) => prev.filter((x) => x.name !== name));
    });
  };

  const persistRoutines = (next: RoutineItem[]) => {
    setRoutines(next);
    const cth = window.cth as unknown as {
      routinesWrite?: (payload: Record<string, unknown>) => Promise<unknown>;
    };
    void cth?.routinesWrite?.({ routines: next });
  };

  const addRoutine = () => {
    if (!newRoutineName.trim() || !newRoutinePrompt.trim()) return;
    const item: RoutineItem = {
      id: `R-${Date.now().toString(36)}`,
      name: newRoutineName.trim(),
      cron: newRoutineCron.trim() || '0 9 * * *',
      prompt: newRoutinePrompt.trim(),
      enabled: true
    };
    persistRoutines([item, ...routines]);
    setNewRoutineName('');
    setNewRoutinePrompt('');
  };

  const persistTasks = async (next: KanbanTask[]) => {
    setHiveTasks(next);
    setTaskError(null);
    const cth = window.cth as unknown as {
      hiveSaveTasks?: (payload: Record<string, unknown>) => Promise<{ ok?: boolean; error?: string }>;
    };
    const res = await cth?.hiveSaveTasks?.({ tasks: next });
    if (res && res.ok === false) {
      setTaskError(res.error || 'Failed to save tasks.');
    }
  };

  const addKanbanTask = () => {
    const title = quickTask.trim();
    if (!title) return;
    const owner = activeAgent?.name ?? agents[0]?.name ?? 'Michael';
    const nextTask: KanbanTask = {
      id: `OX-${Math.floor(100 + Math.random() * 900)}`,
      title,
      owner,
      ownerId: activeAgent?.id,
      status: 'todo',
      priority: 'med',
      createdAt: new Date().toISOString()
    };
    setQuickTask('');
    void persistTasks([nextTask, ...hiveTasks]);
    if (activeAgent) {
      enqueueMessage(activeAgent.id, title);
    }
  };

  const advanceTask = (id: string) => {
    const next = hiveTasks.map((t) =>
      t.id === id ? { ...t, status: NEXT_STATUS[t.status] } : t
    );
    void persistTasks(next);
  };

  const moveTaskTo = (id: string, status: TaskStatus) => {
    const next = hiveTasks.map((t) => (t.id === id ? { ...t, status } : t));
    void persistTasks(next);
  };

  const cyclePriority = (id: string) => {
    const next = hiveTasks.map((t) =>
      t.id === id ? { ...t, priority: NEXT_PRIORITY[t.priority ?? 'med'] } : t
    );
    void persistTasks(next);
  };

  const toggleMcp = (id: string) => {
    setEnabledMcps((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      const cth = window.cth as unknown as {
        updateConfig?: (patch: Record<string, unknown>) => Promise<unknown>;
      };
      void cth?.updateConfig?.({ mcpDefaults: next });
      return next;
    });
  };

  const checkDesktopTool = (id: string) => {
    setDesktopChecks((prev) => ({ ...prev, [id]: { installed: false, doctorOk: false, loading: true } }));
    const cth = window.cth as unknown as {
      desktopControlStatus?: (toolId: string) => Promise<{
        installed: boolean;
        doctorOk: boolean;
        doctorSummary?: string | null;
        installHint?: string;
        path?: string | null;
      }>;
    };
    cth?.desktopControlStatus?.(id)
      .then((res) => {
        if (!res) {
          setDesktopChecks((prev) => ({
            ...prev,
            [id]: { installed: false, doctorOk: false, summary: 'Run inside the Rust/Tauri app to check PATH.' }
          }));
          return;
        }
        setDesktopChecks((prev) => ({
          ...prev,
          [id]: {
            installed: !!res.installed,
            doctorOk: !!res.doctorOk,
            summary: res.installed
              ? res.doctorSummary || `Found at ${res.path || id}`
              : 'Not installed on PATH.',
            hint: res.installHint || ''
          }
        }));
      })
      .catch(() => {
        setDesktopChecks((prev) => ({
          ...prev,
          [id]: { installed: false, doctorOk: false, summary: 'Check failed.' }
        }));
      });
  };

  const derivedTasks = useMemo<KanbanTask[]>(() => {
    if (hiveTasks.length > 0 || tasksLoaded) return hiveTasks;
    return agents.map((a, i) => ({
      id: `OX-${41 + i}`,
      title: a.action || a.description || 'Standby for next task',
      owner: a.name,
      ownerId: a.id,
      status:
        a.status === 'blocked'
          ? 'review'
          : a.status === 'working' || a.status === 'thinking'
            ? 'in_progress'
            : 'todo'
    }));
  }, [hiveTasks, tasksLoaded, agents]);

  const filteredTasks = useMemo(() => {
    if (taskFilter === 'all') return derivedTasks;
    return derivedTasks.filter((t) => t.status === taskFilter);
  }, [derivedTasks, taskFilter]);

  const filteredMemory = useMemo(() => {
    if (!memText.trim()) return '';
    const sections = memText.split(/(?=^#{1,3}\s+)/m);
    const bySection = sections.filter((sec) => {
      if (memFilter === 'all') return true;
      const head = sec.slice(0, 80).toLowerCase();
      if (memFilter === 'rules') return head.includes('rule') || head.includes('constraint') || head.includes('guideline');
      if (memFilter === 'notes') return head.includes('note') || head.includes('fact') || head.includes('memory');
      return head.includes('work') || head.includes('task') || head.includes('handoff') || head.includes('status');
    });
    const q = memQuery.trim().toLowerCase();
    const byQuery = q ? bySection.filter((sec) => sec.toLowerCase().includes(q)) : bySection;
    return byQuery.join('').trim();
  }, [memText, memFilter, memQuery]);

  if (activeNav === 'harness') {
    return <HarnessView activeAgent={activeAgent} onGoHome={onGoHome} />;
  }

  if (activeNav === 'tasks') {
    return (
      <div className="ox-view">
        <div className="ox-view-head">
          <div>
            <h2>Tasks</h2>
            <p>Live Kanban persisted to hive/tasks.json. Click any card to advance its status.</p>
          </div>
          <div className="ox-view-actions">
            <div className="ox-seg">
              {(['all', 'todo', 'in_progress', 'review', 'done'] as const).map((k) => (
                <button key={k} type="button" className={taskFilter === k ? 'active' : ''} onClick={() => setTaskFilter(k)}>
                  {k === 'in_progress' ? 'In Progress' : k[0].toUpperCase() + k.slice(1)}
                </button>
              ))}
            </div>
            <button type="button" className="ox-btn-ghost" onClick={() => onOpenClassicTab('tasks')}>
              Full Board ↗
            </button>
          </div>
        </div>

        <div className="ox-quick-row">
          <input
            className="ox-input"
            placeholder={`Add a task for ${activeAgent?.name ?? 'Michael'}…`}
            value={quickTask}
            onChange={(e) => setQuickTask(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') addKanbanTask();
            }}
          />
          <button type="button" className="ox-send-btn" onClick={addKanbanTask}>
            Add Task
          </button>
        </div>

        {taskError && (
          <div className="ox-info-sub" style={{ color: '#b45309' }}>{taskError}</div>
        )}

        <div className="ox-kanban-grid">
          {KANBAN_COLS.filter((col) => taskFilter === 'all' || taskFilter === col.key).map((col) => {
            const colTasks = filteredTasks.filter((t) => t.status === col.key);
            return (
              <div
                key={col.key}
                className={`ox-kanban-col ${dragOverCol === col.key ? 'drag-over' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOverCol(col.key);
                }}
                onDragLeave={() => setDragOverCol((cur) => (cur === col.key ? null : cur))}
                onDrop={(e) => {
                  e.preventDefault();
                  const dropped = e.dataTransfer.getData('text/plain') || dragTaskId;
                  if (dropped) moveTaskTo(dropped, col.key);
                  setDragTaskId(null);
                  setDragOverCol(null);
                }}
              >
                <div className="ox-kanban-col-head">
                  <span>{col.label}</span>
                  <span className="ox-id-pill">{colTasks.length}</span>
                </div>
                {colTasks.map((t) => {
                  const prio: TaskPriority = t.priority ?? 'med';
                  return (
                    <div
                      key={t.id}
                      draggable
                      role="button"
                      tabIndex={0}
                      className="ox-kanban-card"
                      title="Drag to move column, or click to advance"
                      onDragStart={(e) => {
                        setDragTaskId(t.id);
                        e.dataTransfer.setData('text/plain', t.id);
                      }}
                      onDragEnd={() => {
                        setDragTaskId(null);
                        setDragOverCol(null);
                      }}
                      onClick={() => advanceTask(t.id)}
                      onKeyDown={(e) => { if (e.key === 'Enter') advanceTask(t.id); }}
                    >
                      <div className="ox-info-top">
                        <span className="ox-id-pill">{t.id}</span>
                        <button
                          type="button"
                          className={`ox-priority-pill ${prio}`}
                          style={{ border: 'none', cursor: 'pointer' }}
                          title="Cycle priority"
                          onClick={(e) => {
                            e.stopPropagation();
                            cyclePriority(t.id);
                          }}
                        >
                          {prio}
                        </button>
                      </div>
                      <div className="ox-info-title">{t.title}</div>
                      <div className="ox-info-sub">Owner: {t.owner}</div>
                    </div>
                  );
                })}
                {colTasks.length === 0 && (
                  <div className="ox-info-sub" style={{ padding: '10px 4px', textAlign: 'center' }}>
                    Drop task here
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (activeNav === 'inbox') {
    const inboxItems = [
      ...agents
        .filter((a) => a.status === 'blocked')
        .map((a) => ({
          id: `ask:${a.id}`,
          kind: 'asks me' as const,
          title: `${a.name} needs your approval`,
          sub: a.blockReason?.summary || a.action || 'Waiting on input',
          cta: 'Review',
          action: () => { onSelectAgent(a.id); onGoHome(); }
        })),
      ...agents
        .filter((a) => a.status === 'working' || a.status === 'thinking')
        .map((a) => ({
          id: `route:${a.id}`,
          kind: 'routed' as const,
          title: `${a.name} is working`,
          sub: a.action || a.description || 'Executing queued prompt',
          cta: 'Focus',
          action: () => { onSelectAgent(a.id); onGoHome(); }
        })),
      ...webhookTriggers.map((w, i) => ({
        id: `hook:${i}`,
        kind: 'webhooks' as const,
        title: w.name || `Webhook trigger #${i + 1}`,
        sub: `${w.enabled ? 'Enabled' : 'Paused'} · mode: ${w.mode}`,
        cta: 'Inspect',
        action: () => onOpenClassicTab('triggers')
      }))
    ];

    const visibleItems = inboxFilter === 'all'
      ? inboxItems
      : inboxItems.filter((item) => item.kind === inboxFilter);

    return (
      <div className="ox-view">
        <div className="ox-view-head">
          <div>
            <h2>Inbox</h2>
            <p>Unified queue for agent approvals, routed messages, Slack, and webhooks.</p>
          </div>
          <div className="ox-view-actions">
            <div className="ox-seg">
              {(['all', 'asks me', 'routed', 'webhooks'] as const).map((k) => (
                <button key={k} type="button" className={inboxFilter === k ? 'active' : ''} onClick={() => setInboxFilter(k)}>
                  {k[0].toUpperCase() + k.slice(1)}
                </button>
              ))}
            </div>
            <button type="button" className="ox-btn-ghost" onClick={() => onOpenClassicTab('human')}>
              Ask Me Queue ↗
            </button>
          </div>
        </div>

        <div className="ox-list">
          {visibleItems.map((item) => (
            <div key={item.id} className="ox-list-row">
              <div>
                <div className="ox-info-title">{item.title}</div>
                <div className="ox-info-sub">{item.sub}</div>
              </div>
              <button type="button" className="ox-btn-ghost" onClick={item.action}>
                {item.cta}
              </button>
            </div>
          ))}
          {visibleItems.length === 0 && (
            <div className="ox-empty">
              <div className="ox-empty-title">Inbox zero</div>
              <p>No {inboxFilter === 'all' ? 'pending items' : `${inboxFilter} items`} right now.</p>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (activeNav === 'automations') {
    return (
      <div className="ox-view">
        <div className="ox-view-head">
          <div>
            <h2>Automations</h2>
            <p>Context compaction, clear-on-switch, scheduled missions, and inbound webhooks.</p>
          </div>
          <button type="button" className="ox-btn-ghost" onClick={() => onOpenClassicTab('triggers')}>
            Edit Triggers ↗
          </button>
        </div>

        <div className="ox-card-grid">
          <div className="ox-info-card">
            <div className="ox-info-top"><span className="ox-id-pill">AUTO-1</span><span className="ox-status-pill active">Ready</span></div>
            <div className="ox-info-title">Context Auto-Compact</div>
            <div className="ox-info-sub">Compacts long sessions automatically when context crosses threshold.</div>
          </div>
          <div className="ox-info-card">
            <div className="ox-info-top"><span className="ox-id-pill">AUTO-2</span><span className="ox-status-pill active">Ready</span></div>
            <div className="ox-info-title">Clear on Work Switch</div>
            <div className="ox-info-sub">Hands off state to memory.md before resetting context between jobs.</div>
          </div>
          <div className="ox-info-card">
            <div className="ox-info-top"><span className="ox-id-pill">HOOKS</span><span className="ox-status-pill done">{webhookTriggers.length} active</span></div>
            <div className="ox-info-title">Inbound Webhooks</div>
            <div className="ox-info-sub">GitHub, Linear, Telegram, and custom HTTP endpoints.</div>
          </div>
        </div>

        <div className="ox-view-head" style={{ marginTop: 8 }}>
          <div>
            <h2 style={{ fontSize: 16 }}>Scheduled Routines (Cron)</h2>
            <p>Recurring prompts saved to hive/routines.json.</p>
          </div>
        </div>

        <div className="ox-quick-row" style={{ flexWrap: 'wrap' }}>
          <input
            className="ox-input"
            style={{ minWidth: 160 }}
            placeholder="Routine name (e.g. Morning standup)"
            value={newRoutineName}
            onChange={(e) => setNewRoutineName(e.target.value)}
          />
          <input
            className="ox-input"
            style={{ maxWidth: 140, fontFamily: 'var(--ox-mono)' }}
            placeholder="0 9 * * *"
            value={newRoutineCron}
            onChange={(e) => setNewRoutineCron(e.target.value)}
          />
          <input
            className="ox-input"
            style={{ minWidth: 220 }}
            placeholder="Prompt to run…"
            value={newRoutinePrompt}
            onChange={(e) => setNewRoutinePrompt(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') addRoutine(); }}
          />
          <button type="button" className="ox-send-btn" onClick={addRoutine}>Add Routine</button>
        </div>

        <div className="ox-list">
          {routines.map((r) => (
            <div key={r.id} className="ox-list-row" style={{ gap: 12 }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="ox-info-title">
                  {r.name} <span className="ox-id-pill" style={{ marginLeft: 6 }}>{r.cron}</span>
                </div>
                <div className="ox-info-sub">{r.prompt}</div>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className={r.enabled ? 'ox-btn-toggle on' : 'ox-btn-toggle'}
                  onClick={() => persistRoutines(routines.map((x) => (x.id === r.id ? { ...x, enabled: !x.enabled } : x)))}
                >
                  {r.enabled ? 'On' : 'Paused'}
                </button>
                <button
                  type="button"
                  className="ox-btn-ghost"
                  style={{ height: 26, padding: '0 9px', fontSize: 11 }}
                  onClick={() => persistRoutines(routines.filter((x) => x.id !== r.id))}
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
          {routines.length === 0 && (
            <div className="ox-empty" style={{ padding: '20px 16px' }}>
              <div className="ox-empty-title">No scheduled routines yet</div>
              <p style={{ margin: 0, fontSize: 12 }}>Add a daily summary or weekly changelog above.</p>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (activeNav === 'memory') {
    const selectedMemAgent = agents.find((a) => a.id === memAgentId);
    return (
      <div className="ox-view">
        <div className="ox-view-head">
          <div>
            <h2>Memory</h2>
            <p>Live per-agent memory.md reader with section filtering and search.</p>
          </div>
          <div className="ox-view-actions">
            <div className="ox-seg">
              {(['all', 'rules', 'notes', 'work'] as const).map((k) => (
                <button key={k} type="button" className={memFilter === k ? 'active' : ''} onClick={() => setMemFilter(k)}>
                  {k[0].toUpperCase() + k.slice(1)}
                </button>
              ))}
            </div>
            <button type="button" className="ox-btn-ghost" onClick={() => onOpenClassicTab('memory')}>
              Memory Graph ↗
            </button>
          </div>
        </div>

        <div className="ox-quick-row">
          <select
            className="ox-input"
            style={{ maxWidth: 220 }}
            value={memAgentId}
            onChange={(e) => setMemAgentId(e.target.value)}
            aria-label="Select agent memory"
          >
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}{a.isGod ? ' (orchestrator)' : ''}
              </option>
            ))}
          </select>
          <input
            type="search"
            className="ox-input"
            placeholder="Search memory.md sections…"
            value={memQuery}
            onChange={(e) => setMemQuery(e.target.value)}
          />
        </div>

        {memLoading ? (
          <div className="ox-empty"><div className="ox-empty-title">Loading memory.md…</div></div>
        ) : filteredMemory ? (
          <div className="ox-memory-box">{filteredMemory}</div>
        ) : (
          <div className="ox-empty">
            <div className="ox-empty-title">No memory entries for {selectedMemAgent?.name ?? 'this agent'}</div>
            <p>{memText ? 'No sections match the current filter or search query.' : 'hive/agents/<id>/memory.md is empty or not created yet.'}</p>
          </div>
        )}
      </div>
    );
  }

  if (activeNav === 'capabilities') {
    const list = capTab === 'installed' ? MCP_CATALOG.filter((m) => enabledMcps[m.id]) : MCP_CATALOG;
    return (
      <div className="ox-view">
        <div className="ox-view-head">
          <div>
            <h2>Capabilities</h2>
            <p>Toggle MCP servers and tools per floor. Changes persist automatically to config.json.</p>
          </div>
          <div className="ox-view-actions">
            <div className="ox-seg">
              <button type="button" className={capTab === 'catalog' ? 'active' : ''} onClick={() => setCapTab('catalog')}>Catalog ({MCP_CATALOG.length})</button>
              <button type="button" className={capTab === 'installed' ? 'active' : ''} onClick={() => setCapTab('installed')}>Enabled ({Object.values(enabledMcps).filter(Boolean).length})</button>
            </div>
            <button type="button" className="ox-btn-ghost" onClick={() => onOpenClassicTab('skills')}>
              Skills ↗
            </button>
          </div>
        </div>

        <div className="ox-card-grid">
          {list.map((m) => {
            const on = !!enabledMcps[m.id];
            const isDesktopTool = m.id === 'deskdive' || m.id === 'freefall';
            const check = desktopChecks[m.id];
            return (
              <div key={m.id} className="ox-info-card">
                <div className="ox-info-top">
                  <span className="ox-info-title">{m.label}</span>
                  <span className={`ox-status-pill ${m.tier === 'safe-readonly' ? 'active' : 'blocked'}`}>{m.tier}</span>
                </div>
                <div className="ox-info-sub">{m.description}</div>
                <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                  <button
                    type="button"
                    className={on ? 'ox-btn-toggle on' : 'ox-btn-toggle'}
                    onClick={() => toggleMcp(m.id)}
                  >
                    {on ? 'Enabled' : 'Disabled'}
                  </button>
                  {isDesktopTool && (
                    <button
                      type="button"
                      className="ox-btn-ghost"
                      style={{ height: 26, padding: '0 10px', fontSize: 11.5 }}
                      onClick={() => checkDesktopTool(m.id)}
                    >
                      {check?.loading ? 'Checking…' : 'Check Status'}
                    </button>
                  )}
                </div>
                {isDesktopTool && check && !check.loading && (
                  <div className="ox-info-sub" style={{ marginTop: 6, fontSize: 11, fontFamily: 'var(--ox-mono)' }}>
                    <span style={{ color: check.installed ? 'var(--ox-ok)' : '#b45309', fontWeight: 700 }}>
                      {check.installed ? (check.doctorOk ? '● Ready' : '● Installed') : '○ Not found'}
                    </span>{' '}
                    {check.summary}
                    {!check.installed && check.hint && (
                      <div style={{ marginTop: 4 }}>
                        <button
                          type="button"
                          className="ox-btn-ghost"
                          style={{ height: 22, padding: '0 8px', fontSize: 10.5 }}
                          onClick={() => navigator.clipboard?.writeText(check.hint!).catch(() => undefined)}
                        >
                          Copy install command
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (activeNav === 'integrations') {
    const openIntegrations = () => {
      window.dispatchEvent(new CustomEvent('ox:open-integrations'));
      onOpenSettings();
    };
    const items = [
      { name: 'AI Providers', desc: 'Claude Code, Codex, Gemini, Antigravity, Qwen, OpenCode, Hermes, Kilo.' },
      { name: 'Phone / Telegram / Slack', desc: 'Approve blocked agents, check status, and send prompts right from your phone.' },
      { name: 'GitHub & Linear', desc: 'Inbound webhooks routed to your orchestrator or temp workers.' },
      { name: 'Keys & Secrets', desc: 'Live secrets via md-secret without restarting running agents.' }
    ];
    return (
      <div className="ox-view">
        <div className="ox-view-head">
          <div>
            <h2>Integrations</h2>
            <p>Connect AI engines, messaging channels, repositories, and encrypted secrets.</p>
          </div>
          <button type="button" className="ox-btn-ghost" onClick={openIntegrations}>
            Open Settings ↗
          </button>
        </div>

        <div className="ox-card-grid">
          {items.map((it) => (
            <div key={it.name} className="ox-info-card">
              <div className="ox-info-title">{it.name}</div>
              <div className="ox-info-sub">{it.desc}</div>
              <div style={{ marginTop: 8 }}>
                <button type="button" className="ox-btn-ghost" onClick={openIntegrations}>Configure</button>
              </div>
            </div>
          ))}
        </div>

        <div className="ox-card-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))' }}>
          <div className="ox-info-card" style={{ cursor: 'default' }}>
            <div className="ox-info-top">
              <span className="ox-info-title">Rust Webhook Server</span>
              <span className={`ox-status-pill ${hookStatus?.running ? 'active' : 'done'}`}>
                {hookStatus?.running ? 'Running' : 'Stopped'}
              </span>
            </div>
            <div className="ox-info-sub" style={{ fontFamily: 'var(--ox-mono)', fontSize: 11 }}>
              {hookStatus?.url || 'http://127.0.0.1:47821'} · POST /hooks/&lt;id&gt; · {hookStatus?.eventCount ?? 0} events
            </div>
            {hookErr && <div className="ox-info-sub" style={{ color: '#b45309' }}>{hookErr}</div>}
            <div style={{ marginTop: 8 }}>
              <button
                type="button"
                className={hookStatus?.running ? 'ox-btn-toggle on' : 'ox-btn-toggle'}
                onClick={toggleWebhookServer}
              >
                {hookStatus?.running ? 'Stop Server' : 'Start Server'}
              </button>
            </div>
          </div>

          <div className="ox-info-card" style={{ cursor: 'default' }}>
            <div className="ox-info-top">
              <span className="ox-info-title">Secret Vault (0600)</span>
              <span className="ox-id-pill">{vaultSecrets.length} stored</span>
            </div>
            <div className="ox-info-sub">Write-only to the UI: secret values never return to the renderer.</div>
            <div className="ox-quick-row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
              <input
                className="ox-input"
                style={{ height: 30, fontSize: 12, minWidth: 120 }}
                placeholder="KEY_NAME"
                value={secretName}
                onChange={(e) => setSecretName(e.target.value)}
              />
              <input
                type="password"
                className="ox-input"
                style={{ height: 30, fontSize: 12, minWidth: 120 }}
                placeholder="Secret value"
                value={secretValue}
                onChange={(e) => setSecretValue(e.target.value)}
              />
              <button type="button" className="ox-btn-ghost" style={{ height: 30 }} onClick={saveVaultSecret}>
                Save
              </button>
            </div>
            {secretErr && <div className="ox-info-sub" style={{ color: '#b45309', marginTop: 4 }}>{secretErr}</div>}
            {vaultSecrets.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                {vaultSecrets.map((s) => (
                  <span key={s.name} className="ox-ctx-chip">
                    <span>{s.name}</span>
                    <button type="button" aria-label={`Delete ${s.name}`} onClick={() => deleteVaultSecret(s.name)}>×</button>
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // temps
  return (
    <div className="ox-view">
      <div className="ox-view-head">
        <div>
          <h2>Temp Workers</h2>
          <p>Short-lived workers spawned for Slack, webhooks, and isolated errands.</p>
        </div>
        <button type="button" className="ox-btn-ghost" onClick={() => onOpenClassicTab('workers')}>
          Manage Temps ↗
        </button>
      </div>
      <div className="ox-empty">
        <div className="ox-empty-title">0 active temps</div>
        <p>Temps auto-archive cleanly when their task finishes.</p>
      </div>
    </div>
  );
}
