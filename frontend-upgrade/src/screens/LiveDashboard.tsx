import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { createRequestGate } from '../governorEvals';
import { useVisibilityPoll } from '../hooks/useVisibilityPoll';
import {
  parseConflictList,
  parseHandoffList,
  parseLeaseList,
} from '../liveDashboard';
import type { Conflict, Handoff, Lease } from '../liveDashboard';
import type { HarnessEvent } from '../liveEvents';
import type { EventStreamStatus } from '../liveEvents';
import { parseEventStreamStatus } from '../liveEvents';
import {
  createLiveEventBuffer,
  eventKindLabel,
  filterLiveEvents,
  isHarnessEvent,
  LIVE_EVENT_KINDS,
  mergeLiveEvents,
} from '../liveEvents';
import { EmptyState, LoadingSkeleton } from '../UiStates';
import { Icon, type WorkIconName } from './work-icons';
import MagicBento from '../components/MagicBento';
import { OperationsArt } from './Operations';
import { formatUsdCost } from '../formatUsdCost';
import { buildFlamegraphSegments } from '../costFlamegraph';
import type { FlameSegment } from '../costFlamegraph';
import './live-dashboard-bento.css';
import './diagnostics.css';
import './ops.css';
import './ops-v1.css';
import './page2.css';

type StreamStatus = EventStreamStatus;
const kinds = LIVE_EVENT_KINDS;

function previewEvents(): HarnessEvent[] {
  const now = Date.now();
  return [
    { id: 4, kind: 'task_started', actor: 'Atlas', ts: now - 15000, payload: { taskId: 'API validation' } },
    { id: 3, kind: 'verify_finished', actor: 'Forge', ts: now - 45000, payload: { ok: true } },
    { id: 2, kind: 'lease_claimed', actor: 'Atlas', ts: now - 60000, payload: { taskId: 'API validation' } },
    { id: 1, kind: 'handoff_write', actor: 'Forge', ts: now - 90000, payload: { taskId: 'Release review' } },
  ];
}

function MetricCard({ icon, label, value, detail, tone }: {
  icon: WorkIconName; label: string; value: string | number; detail: string; tone?: string;
}) {
  return <div className="live-metric">
    <div className="live-metric-head"><span><Icon name={icon} size={18} /></span><h2>{label}</h2></div>
    <OperationsArt icon={icon} />
    <strong data-tone={tone}>{value}</strong><small>{detail}</small>
  </div>;
}

export default function LiveDashboard() {
  const available = isTauri();
  const [connection, setConnection] = useState(available ? 'Connecting' : 'Preview');
  const [streamError, setStreamError] = useState('');
  const [events, setEvents] = useState<HarnessEvent[]>(() => available ? [] : previewEvents());
  const [paused, setPaused] = useState(false);
  const [bufferedCount, setBufferedCount] = useState(0);
  const [droppedEvents, setDroppedEvents] = useState(0);
  const [subscribers, setSubscribers] = useState(0);
  const [kindFilter, setKindFilter] = useState('all');
  const eventBuffer = useRef(createLiveEventBuffer());
  const pausedRef = useRef(false);
  const [leases, setLeases] = useState<Lease[]>(() => available ? [] : [{ taskId: 'API validation', agentId: 'Atlas', patterns: ['src/api/**'] }]);
  const [handoffs, setHandoffs] = useState<Handoff[]>(() => available ? [] : [{ taskId: 'Release review', fromAgent: 'Forge', toAgent: 'Atlas', verifyStatus: 'passed' }]);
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
  const [flameSegments, setFlameSegments] = useState<FlameSegment[]>([]);
  const [selectedAgent, setSelectedAgent] = useState<string | null>(null);
  const [alertsMuted, setAlertsMuted] = useState(false);
  const [streamStoppedAlert, setStreamStoppedAlert] = useState(false);

  useEffect(() => {
    if (!available) return;
    let active = true;
    let source: EventSource | undefined;
    setConnection('Connecting');
    setStreamError('');
    setEvents([]);
    setPaused(false);
    pausedRef.current = false;
    setBufferedCount(0);
    setDroppedEvents(0);
    eventBuffer.current.clear();
    invoke<unknown>('event_stream_start').then(raw => {
      if (!active) return;
      const status = parseEventStreamStatus(raw);
      if (!status.running || status.url !== 'http://127.0.0.1:48125/events') {
        throw new Error('The event stream is not available at the expected local address.');
      }
      setDroppedEvents(status.droppedEvents);
      setSubscribers(status.subscribers);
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
          const parsed = JSON.parse(message.data) as unknown;
          if (!isHarnessEvent(parsed, kind)) return;
          const event = parsed;
          if (pausedRef.current) {
            eventBuffer.current.push(event);
            setBufferedCount(eventBuffer.current.size());
          } else {
            setEvents(current => mergeLiveEvents(current, [event]));
          }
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
    Promise.all([
      invoke<unknown>('harness_lease_list'),
      invoke<unknown>('harness_handoff_list'),
      invoke<StreamStatus>('event_stream_status')
    ])
      .then(([leaseRaw, handoffRaw, statusRaw]) => {
        if (!gate.isCurrent(token)) return;
        const nextLeases = parseLeaseList(leaseRaw);
        const nextHandoffs = parseHandoffList(handoffRaw);
        const status = parseEventStreamStatus(statusRaw);
        setLeases(nextLeases);
        setHandoffs(nextHandoffs);
        setSubscribers(status.subscribers);
        setDroppedEvents(status.droppedEvents);
        setDataError('');
      }).catch(error => {
        if (gate.isCurrent(token)) setDataError(String(error));
      }).finally(() => {
        if (gate.isCurrent(token)) setDataLoading(false);
      });
    return () => { gate.invalidate(); };
  }, [available, revision]);

  // Poll event_stream_status so an external event_stream_stop immediately surfaces role="alert" (#112).
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const checkStreamStatus = useCallback(async (): Promise<boolean> => {
    try {
      const statusRaw = await invoke<unknown>('event_stream_status');
      if (!mountedRef.current) return true;
      const status = parseEventStreamStatus(statusRaw);
      setSubscribers(status.subscribers);
      setDroppedEvents(status.droppedEvents);
      const stopped = !status.running;
      setStreamStoppedAlert(stopped);
      if (stopped) {
        setConnection('Disconnected');
        setStreamError('The event stream is stopped. Click Retry connection to restart.');
        return false;
      }
      return true;
    } catch {
      if (!mountedRef.current) return false;
      setStreamStoppedAlert(true);
      setConnection('Disconnected');
      setStreamError('Could not reach the local event stream service.');
      return false;
    }
  }, []);

  useVisibilityPoll(checkStreamStatus, {
    intervalMs: 1000,
    maxBackoffMs: 16_000,
    enabled: available,
    immediate: false,
  });

  // Load usage breakdown for the Token & Cost Flamegraph (#101).
  useEffect(() => {
    if (!available) return;
    let alive = true;
    invoke<{ byAgent?: Array<{ key: string; turns: number; inputTokens: number; outputTokens: number; cacheReadTokens?: number; costUsd: number }> }>(
      'usage_summary',
      { workspaceId: 'company' },
    ).then(summary => {
      if (!alive || !Array.isArray(summary?.byAgent)) return;
      setFlameSegments(buildFlamegraphSegments(summary.byAgent));
    }).catch(() => {
      if (alive) setFlameSegments([]);
    });
    return () => { alive = false; };
  }, [available, revision]);

  useEffect(() => () => {
    dataGate.current.invalidate();
    checkRequest.current += 1;
  }, []);

  function refreshData() {
    setRevision(value => value + 1);
  }

  function togglePaused() {
    if (pausedRef.current) {
      const buffered = eventBuffer.current.flush();
      setEvents(current => mergeLiveEvents(current, buffered));
      setBufferedCount(0);
      pausedRef.current = false;
      setPaused(false);
    } else {
      pausedRef.current = true;
      setPaused(true);
    }
  }

  function clearView() {
    setEvents([]);
    eventBuffer.current.clear();
    setBufferedCount(0);
  }

  const visibleEvents = filterLiveEvents(events, kindFilter)
    .filter(event => !selectedAgent || event.actor === selectedAgent);

  async function checkLeases(event: React.FormEvent) {
    event.preventDefault();
    if (!available) return;
    const requested = patterns.split('\n').map(value => value.trim()).filter(Boolean);
    if (!requested.length) return;
    setCheckError('');
    setConflicts(null);
    setCheckingLeases(true);
    const request = ++checkRequest.current;
    try {
      const result = await invoke<unknown>('harness_lease_check', { patterns: requested });
      if (request !== checkRequest.current) return;
      setConflicts(parseConflictList(result));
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
    {!available && <p role="status" className="live-preview-note"><Icon name="board" size={16} />
      Browser preview · Sample data. Open the desktop app for live harness activity.</p>}
    <MagicBento className="live-metric-bento" columns={4} rowHeight={164} gap={12} radius={14}
      theme="dark" glowColor="#5b8cff" enableBorderGlow enableSpotlight spotlightRadius={260}
      enableStars={false} enableTilt={false} enableMagnetism={false} clickEffect textAutoHide intro
      items={[
        { content: <MetricCard icon="activity" label="Event stream" value={connection} tone={connection === 'Connected' ? 'good' : undefined}
          detail={available ? `${subscribers} subscribers · ${bufferedCount} buffered · ${droppedEvents} dropped` : `${events.length} sample events`}/> },
        { content: <MetricCard icon="check-circle" label="Latest verification" value={verify ? (verifyOk ? 'Passed' : 'Failed') : 'No result'}
          tone={verify ? (verifyOk ? 'good' : 'bad') : undefined}
          detail={verify ? `${verify.actor} · ${new Date(verify.ts).toLocaleString()}` : 'Waiting for a verification event'}/> },
        { content: <MetricCard icon="board" label="Active tasks" value={activeTasks.length} detail="In the recent event buffer" /> },
        { content: <MetricCard icon="shield" label="File leases" value={leases.length}
          detail={`${handoffs.length} handoff${handoffs.length === 1 ? '' : 's'} recorded`} /> },
      ]} />
    <div className="live-bento-panels">
      {(streamError || streamStoppedAlert) && <div className="ops-alert" role="alert">
        <span>{streamError || 'The event stream is offline.'} {connection === 'Disconnected' ? '' : `(${connection})`}</span>
        {connection === 'Disconnected' && <button type="button" className="ops-btn ops-btn--sm" onClick={() => { setStreamStoppedAlert(false); setStreamRevision(value => value + 1); }}>Retry connection</button>}
      </div>}
      {!alertsMuted && events.some(e => e.kind === 'usage_alert') && (
        <div className="ops-alert" role="alert">
          <span>Runaway usage alert detected — inspect Governor budgets or mute for this session.</span>
          <button type="button" className="ops-btn ops-btn--sm" onClick={() => setAlertsMuted(true)}>Mute alerts</button>
        </div>
      )}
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
          : <EmptyState
            title="No active tasks in the recent event buffer."
            description="The dashboard updates as harness events arrive."
            icon={<Icon name="activity" size={20} />}
          />}
      </section>

      <section className="kova-ops-panel" aria-labelledby="live-handoffs-heading">
        <div className="kova-ops-head">
          <h2 id="live-handoffs-heading">Handoffs</h2>
          <span className="kova-ops-meta">{handoffs.length} recorded</span>
        </div>
        {loading ? <LoadingSkeleton label="Loading handoffs…" count={2} variant="card" />
          : handoffs.length ? <div className="kova-ops-grid">{handoffs.map((handoff, index) => <article className="kova-ops-card" key={index}>
            <div className="kova-ops-card-head">
              <strong>{handoff.taskId}</strong>
              <span className="kova-ops-badge" data-state={handoff.verifyStatus === 'passed' ? 'available' : 'half_open'}>{handoff.verifyStatus}</span>
            </div>
            <p className="kova-ops-meta">{handoff.fromAgent} → {handoff.toAgent}</p>
          </article>)}</div>
            : <EmptyState title="No handoffs" description="Completed agent handoffs will show up here." />}
      </section>

      <section className="kova-ops-panel" aria-labelledby="live-leases-heading">
        <div className="kova-ops-head">
          <h2 id="live-leases-heading">File leases</h2>
          <span className="kova-ops-meta">{leases.length} active</span>
        </div>
        {loading ? <LoadingSkeleton label="Loading harness data…" count={3} variant="card" />
          : leases.length ? <div className="kova-ops-grid">{leases.map(lease => <article className="kova-ops-card" key={lease.taskId}>
            <div className="kova-ops-card-head">
              <strong>{lease.taskId}</strong>
              <span className="kova-ops-badge" data-state="available">{lease.agentId}</span>
            </div>
            <p className="kova-ops-meta">{lease.patterns.map(pattern => <span className="ops-code-chip" key={pattern}>{pattern}</span>)}</p>
          </article>)}</div>
            : <EmptyState title="No active leases" description="File leases appear here while agents hold workspace paths." />}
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
            <button type="submit" className="kova-ops-primary" disabled={!available || !patterns.trim() || checkingLeases}>
              <Icon name="shield" size={14} />
              {checkingLeases ? 'Checking…' : 'Check leases'}
            </button>
            <span className="ops-hint">{available ? 'Checks active lease conflicts without claiming files.' : 'Connect the desktop app to check live leases.'}</span>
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

      <section className="kova-ops-panel" aria-labelledby="live-flamegraph-heading">
        <div className="kova-ops-head">
          <h2 id="live-flamegraph-heading">Token &amp; cost flamegraph</h2>
          <div className="p2-header-actions">
            {selectedAgent && (
              <button type="button" className="ops-btn ops-btn--sm" onClick={() => setSelectedAgent(null)}>
                Clear drill-down ({selectedAgent})
              </button>
            )}
            <span className="kova-ops-meta">{flameSegments.length} agent{flameSegments.length === 1 ? '' : 's'}</span>
          </div>
        </div>
        {!flameSegments.length ? (
          <EmptyState title="No usage spend recorded yet" description="Ingest session logs or run agents to populate the per-agent cost breakdown." />
        ) : (
          <div className="p2-flame-list">
            {flameSegments.map(seg => (
              <button
                key={seg.key}
                type="button"
                className="p2-flame-row"
                aria-pressed={selectedAgent === seg.key}
                style={{ textAlign: 'left', background: 'none', border: 0, padding: 0, cursor: 'pointer' }}
                onClick={() => setSelectedAgent(cur => cur === seg.key ? null : seg.key)}
              >
                <div className="p2-flame-meta">
                  <strong>{seg.label}</strong>
                  <span>{seg.tokens.toLocaleString()} tok · {formatUsdCost(seg.costUsd)} ({seg.sharePct.toFixed(1)}%)</span>
                </div>
                <div className="p2-flame-track" role="img" aria-label={`${seg.label} ${seg.sharePct.toFixed(1)}% of spend`}>
                  <div className="p2-flame-bar" style={{ width: `${Math.max(2, seg.sharePct)}%` }} />
                </div>
              </button>
            ))}
          </div>
        )}
      </section>

      <section className="kova-ops-panel" aria-labelledby="live-events-heading">
        <div className="kova-ops-head">
          <h2 id="live-events-heading">Recent events</h2>
          <span className="kova-ops-meta">{visibleEvents.length} shown{paused ? ` · paused (${bufferedCount} buffered)` : ''}</span>
        </div>
        <div className="ops-event-controls">
          <label htmlFor="live-event-kind">Event type</label>
          <select id="live-event-kind" value={kindFilter} onChange={event => setKindFilter(event.target.value)}>
            <option value="all">All event types</option>
            {kinds.map(kind => <option key={kind} value={kind}>{eventKindLabel(kind)}</option>)}
          </select>
          <button type="button" className="ops-btn ops-btn--sm" aria-pressed={paused} onClick={togglePaused}>
            {paused ? 'Resume stream' : 'Pause stream'}
          </button>
          <button type="button" className="ops-btn ops-btn--sm" onClick={clearView}>Clear view</button>
          {paused && <span className="ops-badge" data-state="half_open" role="status" aria-live="polite">
            Paused · {bufferedCount} buffered
          </span>}
        </div>
        {visibleEvents.length ? <ul className="kova-ops-list ops-event-list">{visibleEvents.map(event => <li key={event.id}>
          <div className="kova-ops-card-head">
            <strong>{eventKindLabel(event.kind)}</strong>
            <span className="kova-ops-meta">{event.actor} · {new Date(event.ts).toLocaleString()}</span>
          </div>
        </li>)}</ul> : <EmptyState
          title={events.length ? 'No events match this filter' : 'No events received yet'}
          description={events.length
            ? `Nothing in the view matches ${eventKindLabel(kindFilter)}.`
            : 'The live SSE stream populates this list as harness activity arrives.'}
        />}
      </section>
    </div>
  </main>;
}
