import { useEffect, useState } from 'react';
import { SQUAD_PRESETS, type ReplayEvent, type SquadPreset } from './proFeatures';

interface SquadsModalProps {
  open: boolean;
  onClose: () => void;
  onLaunch: (preset: SquadPreset) => void;
  onAddAgent: () => void;
}

export function SquadsModal({ open, onClose, onLaunch, onAddAgent }: SquadsModalProps) {
  if (!open) return null;
  return (
    <div
      className="ox-cmdk-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="One-Click Agent Squads"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="ox-modal-panel">
        <div className="ox-output-head">
          <div>
            <div className="ox-output-title">One-Click Agent Squads</div>
            <div className="ox-info-sub">Launch a pre-configured team workflow in one click.</div>
          </div>
          <button type="button" className="ox-icon-btn" onClick={onClose}>✕</button>
        </div>
        <div className="ox-modal-body">
          <div className="ox-card-grid">
            {SQUAD_PRESETS.map((preset) => (
              <div key={preset.id} className="ox-info-card" style={{ cursor: 'default' }}>
                <div className="ox-info-top">
                  <span className="ox-info-title">{preset.name}</span>
                  <span className="ox-id-pill">{preset.badge}</span>
                </div>
                <div className="ox-info-sub">{preset.desc}</div>
                <div className="ox-chip-row" style={{ marginTop: 4 }}>
                  {preset.members.map((m) => (
                    <span key={m.role} className="ox-ctx-chip" style={{ fontSize: 10 }}>
                      {m.role}
                    </span>
                  ))}
                </div>
                <div style={{ marginTop: 8, display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="ox-send-btn"
                    style={{ height: 28, fontSize: 12, padding: '0 12px' }}
                    onClick={() => { onLaunch(preset); onClose(); }}
                  >
                    Launch Squad
                  </button>
                  <button
                    type="button"
                    className="ox-btn-ghost"
                    style={{ height: 28, fontSize: 11.5 }}
                    onClick={() => { onClose(); onAddAgent(); }}
                  >
                    + Custom
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

interface RaceModeModalProps {
  open: boolean;
  onClose: () => void;
  agentNames: string[];
  onStartRace: (prompt: string, lanes: string[]) => void;
}

const RACE_LANES = ['Fast / Free (Ollama)', 'Balanced (Sonnet / Gemini)', 'Flagship (Opus / GPT-6)'];

export function RaceModeModal({ open, onClose, agentNames, onStartRace }: RaceModeModalProps) {
  const [prompt, setPrompt] = useState('');
  const [selected, setSelected] = useState<Record<string, boolean>>({
    [RACE_LANES[0]]: true,
    [RACE_LANES[1]]: true,
    [RACE_LANES[2]]: false
  });

  if (!open) return null;
  const activeLanes = RACE_LANES.filter((l) => selected[l]);

  return (
    <div
      className="ox-cmdk-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Parallel Race Mode"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="ox-modal-panel" style={{ maxWidth: 620 }}>
        <div className="ox-output-head">
          <div>
            <div className="ox-output-title">Race Mode (Parallel Compare)</div>
            <div className="ox-info-sub">Send one prompt to multiple tiers/agents at once and pick the winner.</div>
          </div>
          <button type="button" className="ox-icon-btn" onClick={onClose}>✕</button>
        </div>
        <div className="ox-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <textarea
            className="ox-input"
            rows={3}
            style={{ height: 'auto', padding: '10px 12px', resize: 'vertical' }}
            placeholder="Describe the task to race across models…"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {RACE_LANES.map((lane) => {
              const on = !!selected[lane];
              return (
                <button
                  key={lane}
                  type="button"
                  className={on ? 'ox-btn-toggle on' : 'ox-btn-toggle'}
                  onClick={() => setSelected((prev) => ({ ...prev, [lane]: !prev[lane] }))}
                >
                  {on ? '✓ ' : ''}{lane}
                </button>
              );
            })}
          </div>
          <div className="ox-info-sub">
            Available agents: {agentNames.length > 0 ? agentNames.join(', ') : 'Default orchestrator'}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="ox-btn-ghost" onClick={onClose}>Cancel</button>
            <button
              type="button"
              className="ox-send-btn"
              disabled={!prompt.trim() || activeLanes.length < 1}
              onClick={() => {
                onStartRace(prompt.trim(), activeLanes);
                setPrompt('');
                onClose();
              }}
            >
              Start Race ({activeLanes.length})
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface ReplayModalProps {
  open: boolean;
  onClose: () => void;
  events: ReplayEvent[];
}

export function ReplayModal({ open, onClose, events }: ReplayModalProps) {
  const [idx, setIdx] = useState(0);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (!open) { setPlaying(false); return; }
    setIdx(Math.max(0, events.length - 1));
  }, [open, events.length]);

  useEffect(() => {
    if (!open || !playing || events.length === 0) return;
    const t = window.setInterval(() => {
      setIdx((cur) => {
        if (cur >= events.length - 1) {
          setPlaying(false);
          return cur;
        }
        return cur + 1;
      });
    }, 900);
    return () => window.clearInterval(t);
  }, [open, playing, events.length]);

  if (!open) return null;
  const current = events[idx];

  return (
    <div
      className="ox-cmdk-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Session Replay Timeline"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="ox-modal-panel" style={{ maxWidth: 680 }}>
        <div className="ox-output-head">
          <div>
            <div className="ox-output-title">Session Replay ({events.length} events)</div>
            <div className="ox-info-sub">Scrub through prompts, steers, squads, races, and reviews.</div>
          </div>
          <button type="button" className="ox-icon-btn" onClick={onClose}>✕</button>
        </div>
        <div className="ox-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {events.length === 0 ? (
            <div className="ox-empty">
              <div className="ox-empty-title">No replay events yet</div>
              <p>Send a prompt or launch a squad to start recording your timeline.</p>
            </div>
          ) : (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <button
                  type="button"
                  className="ox-btn-ghost"
                  onClick={() => {
                    if (!playing && idx >= events.length - 1) setIdx(0);
                    setPlaying((v) => !v);
                  }}
                >
                  {playing ? 'Pause' : 'Play'}
                </button>
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, events.length - 1)}
                  value={Math.min(idx, Math.max(0, events.length - 1))}
                  onChange={(e) => { setPlaying(false); setIdx(Number(e.target.value)); }}
                  style={{ flex: 1 }}
                  aria-label="Timeline scrubber"
                />
                <span className="ox-id-pill">{idx + 1} / {events.length}</span>
              </div>

              {current && (
                <div className="ox-msg-card">
                  <div className="ox-msg-meta">
                    <span>@{current.agentName} · {current.kind.toUpperCase()}</span>
                    <span>{current.at}</span>
                  </div>
                  <div className="ox-msg-text">{current.text}</div>
                </div>
              )}

              <div className="ox-replay-list">
                {events.map((ev, i) => (
                  <button
                    key={ev.id}
                    type="button"
                    className={`ox-replay-row ${i === idx ? 'active' : ''}`}
                    onClick={() => { setPlaying(false); setIdx(i); }}
                  >
                    <span className="ox-id-pill">{ev.kind}</span>
                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {ev.text}
                    </span>
                    <span style={{ opacity: 0.6 }}>{ev.at}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

interface BrowserPreviewDrawerProps {
  open: boolean;
  onClose: () => void;
}

export function BrowserPreviewDrawer({ open, onClose }: BrowserPreviewDrawerProps) {
  const [url, setUrl] = useState('http://127.0.0.1:5173/');
  const [activeUrl, setActiveUrl] = useState('http://127.0.0.1:5173/');
  const [nonce, setNonce] = useState(0);

  if (!open) return null;

  const navigate = (next: string) => {
    const clean = /^https?:\/\//i.test(next.trim()) ? next.trim() : `http://${next.trim()}`;
    setUrl(clean);
    setActiveUrl(clean);
    setNonce((n) => n + 1);
  };

  return (
    <aside className="ox-output-drawer ox-preview-drawer" aria-label="Live Browser Preview">
      <div className="ox-output-head">
        <div className="ox-output-title">Live Preview</div>
        <div style={{ display: 'flex', gap: 4 }}>
          <button
            type="button"
            className="ox-icon-btn"
            title="Reload preview"
            onClick={() => setNonce((n) => n + 1)}
          >
            ↻
          </button>
          <button type="button" className="ox-icon-btn" title="Close preview" onClick={onClose}>✕</button>
        </div>
      </div>
      <div className="ox-preview-bar">
        <input
          className="ox-input"
          style={{ height: 30, fontSize: 12 }}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') navigate(url); }}
          aria-label="Preview URL"
        />
        <button type="button" className="ox-btn-ghost" style={{ height: 30 }} onClick={() => navigate(url)}>
          Go
        </button>
      </div>
      <iframe
        key={`${activeUrl}-${nonce}`}
        src={activeUrl}
        title="OFFICE-X Live Browser Preview"
        className="ox-preview-frame"
        sandbox="allow-scripts allow-same-origin allow-forms"
      />
    </aside>
  );
}

interface DesktopTakeoverHudProps {
  active: boolean;
  paused: boolean;
  onTogglePause: () => void;
  onStop: () => void;
}

export function DesktopTakeoverHud({ active, paused, onTogglePause, onStop }: DesktopTakeoverHudProps) {
  if (!active) return null;
  return (
    <>
      <div className={`ox-takeover-border ${paused ? 'paused' : ''}`} aria-hidden="true" />
      <div className="ox-takeover-hud" role="status" aria-live="polite">
        <i className={`ox-pulse-dot ${paused ? '' : 'busy'}`} />
        <span style={{ fontWeight: 700, fontSize: 12 }}>
          {paused ? 'Desktop Control Paused' : 'DeskDive Control Armed'}
        </span>
        <span className="ox-kbd-hint">2× Esc to stop</span>
        <button type="button" className="ox-btn-ghost" style={{ height: 24, padding: '0 9px', fontSize: 11 }} onClick={onTogglePause}>
          {paused ? 'Resume' : 'Pause'}
        </button>
        <button type="button" className="ox-stop-btn" onClick={onStop}>
          Stop
        </button>
      </div>
    </>
  );
}
