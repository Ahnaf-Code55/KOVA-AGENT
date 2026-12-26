import { useEffect, useMemo, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { extractWorkspaceTasks, TASK_STATUSES, type TaskRecord, type TaskStatus } from '../tasks';
import { reportLabels, taskCounts, type ReportTask } from '../reportTasks';
import TaskParticleChart from './TaskParticleChart';
import { isPersonRecord } from '../comms';
import { isMeetingRecord } from '../meetings';
import { isUsageSummary } from '../overview';
import { formatUsdCost } from '../formatUsdCost';

type ReportData = {
  tasks?: TaskRecord[];
  people?: number;
  meetings?: number;
  usage?: { turns: number; cost: number };
  errors: string[];
};

export default function Report({ workspaceId, previewTasks, onNavigate }: {
  workspaceId: string | null; previewTasks: ReportTask[] | null; onNavigate: (page: string) => void;
}) {
  const [snapshot, setSnapshot] = useState<{ id: string; data: ReportData } | null>(null);
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<TaskStatus | null>(null);
  const available = isTauri();
  useEffect(() => {
    if (!available || !workspaceId) return;
    let active = true;
    const id = workspaceId;
    const data: ReportData = { errors: [] };
    const load = async (name: string, read: () => Promise<void>) => {
      try { await read(); } catch (error) { data.errors.push(name + ': ' + String(error)); }
    };
    void Promise.all([
      load('Tasks', async () => { data.tasks = extractWorkspaceTasks(await invoke('hive_read_tasks'), id); }),
      load('People', async () => {
        const raw = await invoke<unknown>('people_list', { workspaceId: id });
        if (!Array.isArray(raw)) throw new Error('Invalid response');
        data.people = raw.filter(isPersonRecord).filter(person => person.workspaceId === id).length;
      }),
      load('Meetings', async () => {
        const raw = await invoke<unknown>('meetings_list', { workspaceId: id });
        if (!Array.isArray(raw)) throw new Error('Invalid response');
        data.meetings = raw.filter(isMeetingRecord).filter(meeting => meeting.workspaceId === id).length;
      }),
      load('Agent usage', async () => {
        const raw = await invoke<unknown>('usage_summary', { workspaceId: id });
        if (!isUsageSummary(raw) || raw.workspaceId !== id) throw new Error('Invalid response');
        data.usage = { turns: raw.turns, cost: raw.totalCostUsd };
      }),
    ]).then(() => { if (active) setSnapshot({ id, data }); });
    return () => { active = false; };
  }, [available, workspaceId, revision]);

  const data = snapshot?.id === workspaceId ? snapshot.data : null;
  const loading = Boolean(available && workspaceId && !data);
  const tasks = available ? data?.tasks : previewTasks ?? undefined;
  const counts = useMemo(() => taskCounts(tasks ?? []), [tasks]);
  return <main className="report-screen">
    <header className="report-header"><div><h1>Report</h1><p>Workspace activity and work status</p></div>
      {available && workspaceId && <button onClick={() => { setSnapshot(null); setRevision(value => value + 1); }}>Refresh</button>}
    </header>
    {!available ? <p className="report-note" role="status">Browser preview · Sample tasks from the task board</p> : !workspaceId ? <p className="report-note" role="status">Connect a workspace in the desktop app to load the report. <button onClick={() => onNavigate('Workspace settings')}>Workspace settings</button></p>
      : !data && <p role="status">Loading report…</p>}
    {!!data?.errors.length && <div className="report-note" role="alert">
      {data.errors.map(error => <p key={error}>{error}</p>)}
      <button type="button" onClick={() => { setSnapshot(null); setRevision(value => value + 1); }}>Retry report</button>
    </div>}
    <section className="report-section report-task-section">
      <div className="report-section-head"><div><span className="report-eyebrow">WORKSPACE ACTIVITY</span><h2>Task distribution</h2></div>
        <button onClick={() => onNavigate('Tasks')}>Open Tasks ›</button>
      </div>
      <p className="particle-caption">{tasks ? `${tasks.length} tasks · Select a status to filter the list` : loading ? 'Loading tasks…' : 'Task data unavailable'}</p>
      {tasks && <TaskParticleChart counts={counts} selected={selected} onSelect={setSelected} />}
      {tasks && <div className="report-task-groups">{TASK_STATUSES.filter(status => !selected || status === selected).map(status => {
        const items = tasks.filter(task => task.status === status);
        return <div key={status} className={'sand-' + status}><h3><span className="particle-dot" />{reportLabels[status]} <small>{items.length}</small></h3>
          {items.length ? <ul>{items.map(task => <li key={task.id}><span>{task.title}</span><small>{task.assignee.name}</small></li>)}</ul> : <p>No tasks</p>}
        </div>;
      })}</div>}
    </section>
    <div className="report-functions">
      <section className="report-section"><div className="report-section-head"><h2>Agents</h2><button onClick={() => onNavigate('AI Team')}>Open AI Team ›</button></div>
        <p>{data?.usage ? `${data.usage.turns} recorded turns · ${formatUsdCost(data.usage.cost)}` : loading ? 'Loading usage…' : 'Usage unavailable'}</p>
        <button onClick={() => onNavigate('Evals')}>Evaluations ›</button>
      </section>
      <section className="report-section"><div className="report-section-head"><h2>Meetings</h2><button onClick={() => onNavigate('Meetings')}>Open Meetings ›</button></div><p>{data?.meetings !== undefined ? `${data.meetings} saved meetings` : loading ? 'Loading…' : '— saved meetings'}</p></section>
      <section className="report-section"><div className="report-section-head"><h2>People</h2><button onClick={() => onNavigate('Connected')}>Open Connected ›</button></div><p>{data?.people !== undefined ? `${data.people} contacts` : loading ? 'Loading…' : '— contacts'}</p></section>
      <section className="report-section"><div className="report-section-head"><h2>System</h2><button onClick={() => onNavigate('Live dashboard')}>Live dashboard ›</button></div><p>Events, leases and handoffs</p><button onClick={() => onNavigate('Diagnostics')}>Diagnostics ›</button></section>
    </div>
  </main>;
}
