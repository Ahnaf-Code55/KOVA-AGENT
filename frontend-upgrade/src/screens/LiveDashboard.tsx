import { useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { createRequestGate } from '../governorEvals';
import { Icon } from './work-icons';
import './diagnostics.css';
import './ops.css';
import './ops-v1.css';

type HarnessEvent = { id: number; kind: string; actor: string; ts: number; payload: Record<string, unknown> };
type Lease = { taskId: string; agentId: string; patterns: string[] };
type Handoff = { taskId: string; fromAgent: string; toAgent: string; verifyStatus: string };
type Conflict = { requestedPattern: string; heldByAgent: string; heldByTask: string };
type StreamStatus = { running: boolean; url: string };
const kinds = ['task_started', 'task_finished', 'lease_claimed', 'lease_released', 'verify_finished',
  'handoff_write', 'usage_ingested', 'breaker_tripped', 'breaker_recovered'];

function isLease(value: unknown): value is Lease {
  if (!value || typeof value !== 'object') return false;
  const lease = value as Record<string, unknown>;
  return typeof lease.taskId === 'string' && lease.taskId.length > 0 &&
    typeof lease.agentId === 'string' && lease.agentId.length > 0 &&
    Array.isArray(lease.patterns) && lease.patterns.every((pattern) => typeof pattern === 'string');
}

function isHandoff(value: unknown): value is Handoff {
  if (!value || typeof value !== 'object') return false;
  const handoff = value as Record<string, unknown>;
  return typeof handoff.taskId === 'string' && handoff.taskId.length > 0 &&
    typeof handoff.fromAgent === 'string' && typeof handoff.toAgent === 'string' &&
    typeof handoff.verifyStatus === 'string';
}

function isConflict(value: unknown): value is Conflict {
  if (!value || typeof value !== 'object') return false;
  const conflict = value as Record<string, unknown>;
  return typeof conflict.requestedPattern === 'string' &&
    typeof conflict.heldByAgent === 'string' && typeof conflict.heldByTask === 'string';
}

export default function LiveDashboard() {
  const available = isTauri();
  const [connection, setConnection] = useState('Connecting');
  const [streamError, setStreamError] = useState('');
  const [events, setEvents] = useState<HarnessEvent[]>([]);
  const [leases, setLeases] = useState<Lease[]>([]);
  const [handoffs, setHandoffs] = useState<Handoff[]>([]);
  const [dataError, setDataError] = useState('');
  const [dataLoading, setDataLoading] = useState(false);
  const [patterns, setPatterns] = useState('');
  const [conflicts, setConflicts] = useState<Conflict[] | null>(null);
  const [checkError, setCheckError] = useState('');
  const [checkingLeases, setCheckingLeases] = useState(false);
  const checkRequest = useRef(0);
  const dataGate = useRef(createRequestGate());
  const [revision, setRevision] = useState(0);
  const [streamRevision, setStreamRevision] = useState(0);

  useEffect(() => {
    if (!available) return;
    let active = true;
    let source: EventSource | undefined;
    setConnection('Connecting');
    setStreamError('');
    setEvents([]);
    invoke<StreamStatus>('event_stream_start').then(status => {
      if (!active) return;
      if (!status.running || status.url !== 'http://127.0.0.1:48125/events') {
        throw new Error('The event stream is not available at the expected local address.');
      }
      source = new EventSource(status.url);
      source.onopen = () => { if (active) { setConnection('Connected'); setStreamError(''); } };
      source.onerror = () => {
        if (active) {
          setConnection('Reconnecting');
          setStreamError('The event stream disconnected. The browser will retry.');
        }
      };
      for (const kind of kinds) source.addEventListener(kind, (message: MessageEvent<string>) => {
        if (!active) return;
        try {
          const event = JSON.parse(message.data) as HarnessEvent;
          if (!Number.isSafeInteger(event.id) || event.kind !== kind || typeof event.ts !== 'number' ||
            typeof event.actor !== 'string' || !event.payload || typeof event.payload !== 'object') return;
          setEvents(current => [event, ...current.filter(item => item.id !== event.id)].slice(0, 64));
          if (kind.startsWith('lease_') || kind === 'handoff_write') setRevision(value => value + 1);
        } catch {
          setStreamError('An invalid event was received and ignored.');
        }
      });
    }).catch(error => {
      if (active) { setConnection('Disconnected'); setStreamError(String(error)); }
    });
    return () => {
      active = false;
      source?.close();
      // The server is shared with other consumers, so only close this subscription.
    };
  }, [available, streamRevision]);

  useEffect(() => {
    if (!available) return;
    const gate = dataGate.current;
    const token = gate.next();
    setDataLoading(true);
    Promise.all([invoke<unknown>('harness_lease_list'), invoke<unknown>('harness_handoff_list')])
      .then(([leaseRaw, handoffRaw]) => {
        if (!gate.isCurrent(token)) return;
        if (!Array.isArray(leaseRaw) || !Array.isArray(handoffRaw)) {
          throw new Error('The backend returned malformed harness data.');
        }
        setLeases(leaseRaw.filter(isLease));
        setHandoffs(handoffRaw.filter(isHandoff));
        setDataError('');
      }).catch(error => {
        if (gate.isCurrent(token)) setDataError(String(error));
      }).finally(() => {
        if (gate.isCurrent(token)) setDataLoading(false);
      });
    return () => { gate.invalidate(); };
  }, [available, revision]);

  useEffect(() => () => {
    dataGate.current.invalidate();
    checkRequest.current += 1;
  }, []);

  function refreshData() {
    setRevision(value => value + 1);
  }

  async function checkLeases(event: React.FormEvent) {
    event.preventDefault();
    const requested = patterns.split('\n').map(value => value.trim()).filter(Boolean);
    if (!requested.length) return;
    setCheckError('');
    setConflicts(null);
    setCheckingLeases(true);
    const request = ++checkRequest.current;
    try {
      const result = await invoke<unknown>('harness_lease_check', { patterns: requested });
      if (request !== checkRequest.current) return;
      if (!Array.isArray(result)) throw new Error('The backend returned malformed lease conflicts.');
      setConflicts(result.filter(isConflict));
    } catch (error) {
      if (request === checkRequest.current) setCheckError(String(error));
    } finally {
      if (request === checkRequest.current) setCheckingLeases(false);
    }
  }

  const tasks = new Map<string, HarnessEvent>();
  // Events are newest first. A finished task supersedes its earlier start.
  for (const event of events) {
    const id = event.payload.taskId;
    if ((event.kind === 'task_started' || event.kind === 'task_finished') && typeof id === 'string' && !tasks.has(id)) {
      tasks.set(id, event);
    }
  }
  const activeTasks = [...tasks.values()].filter(event => event.kind === 'task_started');
  const verify = events.find(event => event.kind === 'verify_finished');
  const verifyOk = verify?.payload.ok === true;
  const streamTone = connection === 'Connected' ? 'available' : connection === 'Disconnected' ? 'missing' : 'half_open';
  const loading = dataLoading && leases.length === 0 && handoffs.length === 0;

  return <main className="kova-diagnostics kova-ops ops-v1 live-dashboard">
    <header>
      <div>
        <span className="ops-eyebrow">Operations · Global harness</span>
        <h1>Live mission dashboard</h1>
        <p>Global harness activity and file ownership across workspaces</p>
      </div>
      <button type="button" className="ops-btn" disabled={!available} onClick={refreshData}>
        <Icon name="activity" size={15} />
        Refresh data
      </button>
    </header>
    {!available ? <p role="status" className="ops-notice">Open the Tauri desktop app to connect to the harness.</p> : <>
      <div className="ops-status-strip">
        <div className="ops-stat">
          <span className="ops-stat-label">Event stream</span>
          <div className="ops-stat-row">
            <span className="kova-ops-badge" data-state={streamTone}>{connection}</span>
            <span className="ops-stat-value">127.0.0.1:48125</span>
          </div>
          <small>Server-sent harness events · {events.length} received</small>
        </div>
        <div className="ops-stat">
          <span className="ops-stat-label">Latest verification</span>
          <div className="ops-stat-row">
            <span className={`kova-ops-badge`} data-state={verify ? (verifyOk ? 'available' : 'open') : 'missing'}>
              {verify ? (verifyOk ? 'Passed' : 'Failed') : 'No recent result'}
            </span>
          </div>
          <small>{verify ? `${verify.actor} · ${new Date(verify.ts).toLocaleString()}` : 'Waiting for a verify_finished event'}</small>
        </div>
        <div className="ops-stat">
          <span className="ops-stat-label">Active tasks</span>
          <strong>{activeTasks.length}</strong>
          <small>Started tasks in the recent event buffer</small>
        </div>
        <div className="ops-stat">
          <span className="ops-stat-label">File leases</span>
          <strong>{leases.length}</strong>
          <small>{handoffs.length} handoff{handoffs.length === 1 ? '' : 's'} recorded</small>
        </div>
      </div>

      {streamError && <div className="ops-alert" role="alert">
        <span>{streamError} {connection === 'Disconnected' ? '' : `(${connection})`}</span>
        {connection === 'Disconnected' && <button type="button" className="ops-btn ops-btn--sm" onClick={() => setStreamRevision(value => value + 1)}>Retry connection</button>}
      </div>}
      {dataError && <div className="ops-alert" role="alert">
        <span>Could not load harness data. {dataError}</span>
        <button type="button" className="ops-btn ops-btn--sm" onClick={refreshData} disabled={dataLoading}>Retry data</button>
      </div>}

      <section className="kova-ops-panel" aria-labelledby="live-tasks-heading">
        <div className="kova-ops-head">
          <h2 id="live-tasks-heading">Recently observed tasks</h2>
          <span className="kova-ops-meta">{activeTasks.length} active</span>
        </div>
        {activeTasks.length ? <div className="kova-ops-grid">{activeTasks.map(task => <article className="kova-ops-card" key={task.id}>
          <div className="kova-ops-card-head">
            <strong>{String(task.payload.taskId)}</strong>
            <span className="kova-ops-badge" data-state="available">Started</span>
          </div>
          <p className="kova-ops-meta"><span>Actor: {task.actor}</span><span>{new Date(task.ts).toLocaleString()}</span></p>
        </article>)}</div>
          : <div className="ops-empty">
            <Icon name="activity" size={20} />
            <div>
              <strong>No active tasks in the recent event buffer.</strong>
              <p>The dashboard updates as harness events arrive.</p>
            </div>
          </div>}
      </section>

      <section className="kova-ops-panel" aria-labelledby="live-leases-heading">
        <div className="kova-ops-head">
          <h2 id="live-leases-heading">File leases</h2>
          <span className="kova-ops-meta">{leases.length} active</span>
        </div>
        {loading ? <div className="ops-loading" role="status">
          <p className="ops-loading-label">Loading harness data…</p>
          <div className="kova-ops-grid" aria-hidden="true">
            {[0, 1, 2].map((item) => <span className="ops-skeleton ops-skeleton--card" key={item} />)}
          </div>
        </div>
          : leases.length ? <div className="kova-ops-grid">{leases.map(lease => <article className="kova-ops-card" key={lease.taskId}>
            <div className="kova-ops-card-head">
              <strong>{lease.taskId}</strong>
              <span className="kova-ops-badge" data-state="available">{lease.agentId}</span>
            </div>
            <p className="kova-ops-meta">{lease.patterns.map(pattern => <span className="ops-code-chip" key={pattern}>{pattern}</span>)}</p>
          </article>)}</div>
            : <p className="kova-ops-meta">No active leases.</p>}
        <form className="kova-ops-form ops-lease-check" onSubmit={checkLeases}>
          <div className="kova-ops-field">
            <label htmlFor="live-patterns">Patterns to check, one per line</label>
            <textarea id="live-patterns" rows={3} value={patterns} placeholder={'src-tauri/src/relay.rs\nfrontend-upgrade/src/**'}
              onChange={event => {
                ++checkRequest.current;
                setPatterns(event.target.value);
                setConflicts(null);
                setCheckError('');
                setCheckingLeases(false);
              }} required />
          </div>
          <div className="kova-ops-row">
            <button type="submit" className="kova-ops-primary" disabled={!patterns.trim() || checkingLeases}>
              <Icon name="shield" size={14} />
              {checkingLeases ? 'Checking…' : 'Check leases'}
            </button>
            <span className="ops-hint">Checks active lease conflicts without claiming files.</span>
          </div>
        </form>
        {checkError && <div className="ops-alert" role="alert"><span>{checkError}</span></div>}
        {conflicts && (conflicts.length ? <ul className="kova-ops-list ops-conflicts">{conflicts.map((conflict, index) => <li key={index}>
          <div className="kova-ops-card-head">
            <strong>{conflict.requestedPattern}</strong>
            <span className="kova-ops-badge" data-state="open">Conflict</span>
          </div>
          <p className="kova-ops-meta">Held by {conflict.heldByAgent} · task {conflict.heldByTask}</p>
        </li>)}</ul> : <p className="ops-success" role="status">No conflicts found.</p>)}
      </section>

      <section className="kova-ops-panel" aria-labelledby="live-handoffs-heading">
        <div className="kova-ops-head">
          <h2 id="live-handoffs-heading">Handoffs</h2>
          <span className="kova-ops-meta">{handoffs.length} recorded</span>
        </div>
        {loading ? <div className="ops-loading" role="status">
          <p className="ops-loading-label">Loading handoffs…</p>
          <div className="kova-ops-grid" aria-hidden="true">
            {[0, 1].map((item) => <span className="ops-skeleton ops-skeleton--card" key={item} />)}
          </div>
        </div>
          : handoffs.length ? <div className="kova-ops-grid">{handoffs.map((handoff, index) => <article className="kova-ops-card" key={index}>
            <div className="kova-ops-card-head">
              <strong>{handoff.taskId}</strong>
              <span className="kova-ops-badge" data-state={handoff.verifyStatus === 'passed' ? 'available' : 'half_open'}>{handoff.verifyStatus}</span>
            </div>
            <p className="kova-ops-meta">{handoff.fromAgent} → {handoff.toAgent}</p>
          </article>)}</div>
            : <p className="kova-ops-meta">No handoffs.</p>}
      </section>

      <section className="kova-ops-panel" aria-labelledby="live-events-heading">
        <div className="kova-ops-head">
          <h2 id="live-events-heading">Recent events</h2>
          <span className="kova-ops-meta">{events.length} shown</span>
        </div>
        {events.length ? <ul className="kova-ops-list ops-event-list">{events.map(event => <li key={event.id}>
          <div className="kova-ops-card-head">
            <strong>{event.kind.replaceAll('_', ' ')}</strong>
            <span className="kova-ops-meta">{event.actor} · {new Date(event.ts).toLocaleString()}</span>
          </div>
        </li>)}</ul> : <p className="kova-ops-meta">No events received yet.</p>}
      </section>
    </>}
  </main>;
}
