import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { createRequestGate } from '../governorEvals';
import { useVisibilityPoll } from '../hooks/useVisibilityPoll';
import {
  clampSwarmZoom,
  layoutSwarmDag,
  normalizeSwarmEvent,
  SWARM_EVENT_KINDS,
} from '../swarmGraph';
import type { SwarmDagNode, SwarmEvent, SwarmEventKind } from '../swarmGraph';
import { EmptyState, LoadingSkeleton } from '../UiStates';
import { Icon } from './work-icons';
import './diagnostics.css';
import './ops.css';
import './ops-v1.css';
import './page2.css';

export default function SwarmGraph() {
  const available = isTauri();
  const [mode, setMode] = useState<'live' | 'replay'>('replay');
  const [events, setEvents] = useState<SwarmEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [kindFilter, setKindFilter] = useState<SwarmEventKind | 'all'>('all');
  const [scrubIndex, setScrubIndex] = useState(0);
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null);
  const [zoom, setZoom] = useState(1);
  const gate = useRef(createRequestGate());

  const loadReplay = useCallback(async (): Promise<boolean> => {
    if (!available) return true;
    const token = gate.current.next();
    setLoading(true);
    setError('');
    try {
      const raw = await invoke<unknown>('swarm_events_replay', { sinceSeq: 0, limit: 256 });
      if (!gate.current.isCurrent(token)) return true;
      const list = Array.isArray(raw)
        ? raw.map(normalizeSwarmEvent).filter((e): e is SwarmEvent => e !== null)
        : [];
      list.sort((a, b) => a.seq - b.seq);
      setEvents(list);
      setScrubIndex(Math.max(0, list.length - 1));
      return true;
    } catch (reason) {
      if (gate.current.isCurrent(token)) setError(String(reason));
      return false;
    } finally {
      if (gate.current.isCurrent(token)) setLoading(false);
    }
  }, [available]);

  useEffect(() => {
    void loadReplay();
    return () => { gate.current.invalidate(); };
  }, [loadReplay]);

  useVisibilityPoll(loadReplay, {
    intervalMs: 3000,
    maxBackoffMs: 30_000,
    enabled: available && mode === 'live',
    immediate: false,
  });

  const visibleSlice = useMemo(() => {
    if (!events.length) return [];
    const end = mode === 'live' ? events.length : Math.min(events.length, scrubIndex + 1);
    return events.slice(0, end);
  }, [events, mode, scrubIndex]);

  const layout = useMemo(() => layoutSwarmDag(visibleSlice, kindFilter), [visibleSlice, kindFilter]);
  const nodeMap = useMemo(() => {
    const map = new Map<string, SwarmDagNode>();
    for (const node of layout.nodes) map.set(node.id, node);
    return map;
  }, [layout.nodes]);
  const selectedNode = useMemo(
    () => layout.nodes.find(n => n.seq === selectedSeq) ?? layout.nodes[layout.nodes.length - 1] ?? null,
    [layout.nodes, selectedSeq],
  );

  return <main className="kova-diagnostics kova-ops ops-v1 p2-screen">
    <header>
      <div>
        <span className="ops-eyebrow">Operations · Swarm Timeline</span>
        <h1>Swarm live graph &amp; replay</h1>
        <p>Monotonic lifecycle DAG showing agent spawns, leases, handoffs, breaker trips, and completion.</p>
      </div>
      <div className="p2-header-actions">
        <div className="p2-segmented" role="group" aria-label="View mode">
          <button type="button" aria-pressed={mode === 'live'} onClick={() => setMode('live')}>Live</button>
          <button type="button" aria-pressed={mode === 'replay'} onClick={() => setMode('replay')}>Replay</button>
        </div>
        <button type="button" className="ops-btn" disabled={!available || loading} onClick={() => void loadReplay()}>
          <Icon name="activity" size={15} />
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>
    </header>

    {!available ? <p role="status" className="ops-notice">Open the Tauri desktop app to inspect live swarm events.</p> : <>
      {error && <div className="ops-alert" role="alert">
        <span>{error}</span>
        <button type="button" className="ops-btn ops-btn--sm" onClick={() => void loadReplay()}>Retry</button>
      </div>}

      <section className="kova-ops-panel" aria-label="Replay controls">
        <div className="p2-filter-row" role="group" aria-label="Event kind filters">
          <button type="button" className="p2-chip" aria-pressed={kindFilter === 'all'} onClick={() => setKindFilter('all')}>All ({visibleSlice.length})</button>
          {SWARM_EVENT_KINDS.map(kind => (
            <button key={kind} type="button" className="p2-chip" aria-pressed={kindFilter === kind} onClick={() => setKindFilter(kind)}>
              {kind}
            </button>
          ))}
        </div>
        {mode === 'replay' && events.length > 0 && (
          <div className="p2-scrubber">
            <label htmlFor="swarm-scrub">Replay position: <strong>{Math.min(scrubIndex + 1, events.length)} / {events.length}</strong></label>
            <input
              id="swarm-scrub"
              type="range"
              min={0}
              max={Math.max(0, events.length - 1)}
              value={Math.min(scrubIndex, Math.max(0, events.length - 1))}
              onChange={e => setScrubIndex(Number(e.target.value))}
            />
          </div>
        )}
        {layout.gaps.length > 0 && (
          <p role="status" className="p2-gap-banner">
            Detected {layout.gaps.length} sequence gap{layout.gaps.length === 1 ? '' : 's'} in replay buffer (first missing after #{layout.gaps[0].afterSeq}).
          </p>
        )}
      </section>

      <section className="kova-ops-panel" aria-labelledby="swarm-dag-heading">
        <div className="kova-ops-head">
          <h2 id="swarm-dag-heading">Execution DAG</h2>
          <div className="p2-header-actions">
            <div className="p2-segmented" role="group" aria-label="Zoom controls">
              <button type="button" aria-label="Zoom out" onClick={() => setZoom(z => clampSwarmZoom(z - 0.25))}>−</button>
              <button type="button" aria-label="Reset zoom" onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
              <button type="button" aria-label="Zoom in" onClick={() => setZoom(z => clampSwarmZoom(z + 0.25))}>+</button>
            </div>
            <span className="kova-ops-meta">{layout.nodes.length} node{layout.nodes.length === 1 ? '' : 's'} · {layout.edges.length} edge{layout.edges.length === 1 ? '' : 's'}</span>
          </div>
        </div>
        {loading && !events.length ? <LoadingSkeleton label="Loading swarm replay…" count={3} variant="card" />
          : !layout.nodes.length ? <EmptyState
            title="No swarm events match this view"
            description="Run a harness task or switch the event kind filter to inspect lifecycle transitions."
          /> : (
            <div className="p2-dag-wrap">
              <svg className="p2-dag-svg" width={Math.round(layout.width * zoom)} height={Math.round(layout.height * zoom)} viewBox={`0 0 ${layout.width} ${layout.height}`} role="img" aria-label="Swarm lifecycle graph">
                {layout.edges.map(edge => {
                  const a = nodeMap.get(edge.from);
                  const b = nodeMap.get(edge.to);
                  if (!a || !b) return null;
                  return <line key={`${edge.from}-${edge.to}`} x1={a.x + 80} y1={a.y + 24} x2={b.x + 80} y2={b.y + 24} className="p2-dag-edge" />;
                })}
                {layout.nodes.map(node => (
                  <g
                    key={node.id}
                    transform={`translate(${node.x},${node.y})`}
                    className={`p2-dag-node p2-sev-${node.severity}${selectedNode?.seq === node.seq ? ' is-selected' : ''}`}
                    tabIndex={0}
                    role="button"
                    aria-label={`Event ${node.seq} ${node.kind} by ${node.agentId}`}
                    onClick={() => setSelectedSeq(node.seq)}
                    onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelectedSeq(node.seq); } }}
                  >
                    <rect width={164} height={54} rx={8} />
                    <text x={10} y={21} className="p2-node-title">#{node.seq} · {node.kind}</text>
                    <text x={10} y={39} className="p2-node-sub">{node.agentId}</text>
                  </g>
                ))}
              </svg>
            </div>
          )}
      </section>

      {selectedNode && (
        <section className="kova-ops-panel" aria-labelledby="swarm-inspector-heading">
          <div className="kova-ops-head">
            <h2 id="swarm-inspector-heading">Node inspector · #{selectedNode.seq}</h2>
            <span className="kova-ops-badge" data-state={selectedNode.severity === 'critical' ? 'open' : selectedNode.severity === 'warn' ? 'half_open' : 'available'}>{selectedNode.severity}</span>
          </div>
          <p className="kova-ops-meta">
            <span>Agent: <strong>{selectedNode.agentId}</strong></span>
            <span>Kind: <strong>{selectedNode.kind}</strong></span>
            {selectedNode.parentId && <span>Parent: <strong>{selectedNode.parentId}</strong></span>}
            <span>{new Date(selectedNode.ts).toLocaleString()}</span>
          </p>
          <p>{selectedNode.summary}</p>
        </section>
      )}
    </>}
  </main>;
}
