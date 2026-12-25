import { useCallback, useEffect, useMemo, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { RELAY_MAX_BODY } from './relayChat';
import type { ReportTask } from './reportTasks';
import './kova-status-panel.css';

type CacheStats = {
  cacheDir: string;
  files: number;
  bytes: number;
};

type RelayStatus = {
  running: boolean;
  host: string;
  port: number;
  rooms: number;
  totalMessages: number;
};

type EventStreamStatus = {
  running: boolean;
  port: number;
  subscribers: number;
  buffered: number;
  droppedEvents: number;
};

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

export default function KovaStatusPanel({
  workspace,
  draft,
  modelName,
  effort,
  tasks,
  onNavigate,
}: {
  workspace: 'company' | 'personal';
  draft: string;
  modelName: string;
  effort: string;
  tasks: ReportTask[] | null;
  onNavigate: (page: string) => void;
}) {
  const available = isTauri();
  const [open, setOpen] = useState(true);
  const [cache, setCache] = useState<CacheStats | null>(null);
  const [relay, setRelay] = useState<RelayStatus | null>(null);
  const [stream, setStream] = useState<EventStreamStatus | null>(null);
  const [loading, setLoading] = useState(available);

  const loadLiveStatus = useCallback(async () => {
    if (!available) return;
    const [cacheRes, relayRes, streamRes] = await Promise.allSettled([
      invoke<CacheStats>('ox_cache_stats'),
      invoke<RelayStatus>('relay_status'),
      invoke<EventStreamStatus>('event_stream_status'),
    ]);
    if (cacheRes.status === 'fulfilled') setCache(cacheRes.value);
    if (relayRes.status === 'fulfilled') setRelay(relayRes.value);
    if (streamRes.status === 'fulfilled') setStream(streamRes.value);
    setLoading(false);
  }, [available]);

  useEffect(() => {
    if (!available) return;
    void loadLiveStatus();
    const timer = window.setInterval(() => { void loadLiveStatus(); }, 15_000);
    return () => window.clearInterval(timer);
  }, [available, loadLiveStatus]);

  const draftBytes = useMemo(() => utf8Bytes(draft), [draft]);
  const draftPct = Math.min(100, Math.round((draftBytes / RELAY_MAX_BODY) * 100));
  const draftTone = draftBytes > RELAY_MAX_BODY ? 'danger' : draftPct >= 75 ? 'warn' : 'ok';

  const openTaskCount = useMemo(() => {
    if (!tasks) return null;
    return tasks.filter(t => t.status !== 'done').length;
  }, [tasks]);

  const liveOnline = Boolean(available && (relay?.running || stream?.running));

  return (
    <aside className="ksp" data-open={open ? 'true' : 'false'} aria-label="Session status">
      <button
        type="button"
        className="ksp-toggle"
        aria-expanded={open}
        aria-controls="kova-session-box"
        onClick={() => setOpen(v => !v)}
      >
        <span className="ksp-dot" data-state={liveOnline ? 'live' : available ? 'idle' : 'preview'} aria-hidden="true" />
        <span className="ksp-title">Context</span>
        <span className="ksp-mode">{available ? 'Desktop' : 'Preview'}</span>
        <svg className="ksp-chevron" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>

      {open && (
        <div className="ksp-body" id="kova-session-box">
          <div className="ksp-section">
            <div className="ksp-meter-head">
              <span className="ksp-label">Relay draft</span>
              <span className="ksp-value" data-tone={draftTone}>
                {formatBytes(draftBytes)} / 8 KB
              </span>
            </div>
            <div className="ksp-track" role="progressbar" aria-label="Draft size" aria-valuemin={0} aria-valuemax={RELAY_MAX_BODY} aria-valuenow={Math.min(draftBytes, RELAY_MAX_BODY)}>
              <span className="ksp-fill" data-tone={draftTone} style={{ transform: `scaleX(${draftPct / 100})` }} />
            </div>
            <div className="ksp-row">
              <span className="ksp-label">Context cache</span>
              <span className="ksp-value">
                {!available ? 'Desktop only' : loading ? 'Loading…' : cache ? `${cache.files} · ${formatBytes(cache.bytes)}` : 'Unavailable'}
              </span>
            </div>
          </div>

          <div className="ksp-section">
            <div className="ksp-row">
              <span className="ksp-label">Workspace</span>
              <span className="ksp-value">{workspace === 'company' ? 'Company' : 'Personal'}</span>
            </div>
            <div className="ksp-row">
              <span className="ksp-label">Model</span>
              <span className="ksp-value">{modelName}</span>
            </div>
            <div className="ksp-row">
              <span className="ksp-label">Effort</span>
              <span className="ksp-value">{effort}</span>
            </div>
          </div>

          <div className="ksp-section">
            <div className="ksp-row">
              <span className="ksp-label">Relay</span>
              <span className="ksp-value" data-tone={relay?.running ? 'good' : undefined}>
                {!available ? 'Preview' : loading ? 'Checking…' : relay?.running ? `:${relay.port}` : 'Stopped'}
              </span>
            </div>
            <div className="ksp-row">
              <span className="ksp-label">Event stream</span>
              <span className="ksp-value" data-tone={stream?.running ? 'good' : undefined}>
                {!available ? 'Preview' : loading ? 'Checking…' : stream?.running ? `${stream.buffered} buf` : 'Offline'}
              </span>
            </div>
            <div className="ksp-row">
              <span className="ksp-label">Tasks</span>
              <span className="ksp-value">
                {openTaskCount !== null ? `${openTaskCount} open` : '—'}
              </span>
            </div>
          </div>

          <div className="ksp-actions">
            <button type="button" onClick={() => onNavigate('Context explorer')}>Context</button>
            <button type="button" onClick={() => onNavigate('Evals')}>Evals</button>
            <button type="button" onClick={() => onNavigate('Governor')}>Governor</button>
            <button type="button" onClick={() => onNavigate('Workspace settings')}>Settings</button>
          </div>
        </div>
      )}
    </aside>
  );
}
