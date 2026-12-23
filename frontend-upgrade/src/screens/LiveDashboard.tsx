import { useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import './diagnostics.css';

type HarnessEvent = { id: number; kind: string; actor: string; ts: number; payload: Record<string, unknown> };
type Lease = { taskId: string; agentId: string; patterns: string[] };
type Handoff = { taskId: string; fromAgent: string; toAgent: string; verifyStatus: string };
type Conflict = { requestedPattern: string; heldByAgent: string; heldByTask: string };
type StreamStatus = { running: boolean; url: string };
const kinds = ['task_started', 'task_finished', 'lease_claimed', 'lease_released', 'verify_finished',
  'handoff_write', 'usage_ingested', 'breaker_tripped', 'breaker_recovered'];

export default function LiveDashboard() {
  const available = isTauri();
  const [connection, setConnection] = useState('Connecting');
  const [streamError, setStreamError] = useState('');
  const [events, setEvents] = useState<HarnessEvent[]>([]);
  const [leases, setLeases] = useState<Lease[]>([]);
  const [handoffs, setHandoffs] = useState<Handoff[]>([]);
  const [dataError, setDataError] = useState('');
  const [patterns, setPatterns] = useState('');
  const [conflicts, setConflicts] = useState<Conflict[] | null>(null);
  const [checkError, setCheckError] = useState('');
  const checkRequest = useRef(0);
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
    let active = true;
    Promise.all([invoke<Lease[]>('harness_lease_list'), invoke<Handoff[]>('harness_handoff_list')])
      .then(([nextLeases, nextHandoffs]) => {
        if (active) { setLeases(nextLeases); setHandoffs(nextHandoffs); setDataError(''); }
      }).catch(error => { if (active) setDataError(String(error)); });
    return () => { active = false; };
  }, [available, revision]);

  async function checkLeases(event: React.FormEvent) {
    event.preventDefault();
    const requested = patterns.split('\n').map(value => value.trim()).filter(Boolean);
    if (!requested.length) return;
    setCheckError('');
    setConflicts(null);
    const request = ++checkRequest.current;
    try {
      const result = await invoke<Conflict[]>('harness_lease_check', { patterns: requested });
      if (request === checkRequest.current) setConflicts(result);
    } catch (error) { if (request === checkRequest.current) setCheckError(String(error)); }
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

  return <main className="kova-diagnostics">
    <header><div><h1>Live mission dashboard</h1><p>Global harness activity and file ownership across workspaces</p></div>
      <button type="button" disabled={!available} onClick={() => setRevision(value => value + 1)}>Refresh data</button></header>
    {!available ? <p role="status">Open the Tauri desktop app to connect to the harness.</p> : <>
      <p role="status">Event stream · {connection}</p>
      {streamError && <p role="alert">{streamError} {connection === 'Disconnected' && <button type="button" onClick={() => setStreamRevision(value => value + 1)}>Retry connection</button>}</p>}
      {dataError && <p role="alert">Could not load harness data. {dataError}</p>}
      <section><h2>Recently observed tasks</h2>
        {activeTasks.length ? <ul>{activeTasks.map(task => <li key={task.id}>{String(task.payload.taskId)} · {task.actor}</li>)}</ul>
          : <p>No active tasks in the recent event buffer.</p>}
        <p>Latest verification · {verify ? (verify.payload.ok === true ? 'Passed' : 'Failed') : 'No recent result'}</p>
      </section>
      <section><h2>File leases</h2>
        {leases.length ? <ul>{leases.map(lease => <li key={lease.taskId}>{lease.taskId} · {lease.agentId} · {lease.patterns.join(', ')}</li>)}</ul> : <p>No active leases.</p>}
        <form onSubmit={checkLeases}><label>Patterns to check, one per line
          <textarea value={patterns} onChange={event => {
            ++checkRequest.current;
            setPatterns(event.target.value); setConflicts(null); setCheckError('');
          }} required /></label>
          <button type="submit" disabled={!patterns.trim()}>Check leases</button></form>
        {checkError && <p role="alert">{checkError}</p>}
        {conflicts && (conflicts.length ? <ul>{conflicts.map((conflict, index) => <li key={index}>{conflict.requestedPattern} · held by {conflict.heldByAgent} ({conflict.heldByTask})</li>)}</ul> : <p role="status">No conflicts found.</p>)}
      </section>
      <section><h2>Handoffs</h2>{handoffs.length ? <ul>{handoffs.map((handoff, index) => <li key={index}>
        {handoff.taskId} · {handoff.fromAgent} → {handoff.toAgent} · {handoff.verifyStatus}
      </li>)}</ul> : <p>No handoffs.</p>}</section>
      <section><h2>Recent events</h2>{events.length ? <ul>{events.map(event => <li key={event.id}>
        {event.kind.replaceAll('_', ' ')} · {event.actor} · {new Date(event.ts).toLocaleString()}
      </li>)}</ul> : <p>No events received yet.</p>}</section>
    </>}
  </main>;
}
