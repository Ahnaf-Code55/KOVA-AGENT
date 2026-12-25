import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { createRequestGate } from '../governorEvals';
import {
  parseScheduledMission,
  parseScheduledMissions,
  schedulerDuePayload,
  schedulerTogglePayload,
  schedulerUpsertPayload,
} from '../desktopIpc';
import type { ParsedSchedule, ScheduledMission } from '../desktopIpc';
import './ops.css';
import './ops-v1.css';
import './page2.css';

// Natural-language routine scheduler (Issue #192, integration tracked in
// #205). The backend exposes no delete command, so Pause is the off switch
// for a routine (verified live in the #205 desktop smoke).
export default function SchedulerPanel() {
  const available = isTauri();
  const [missions, setMissions] = useState<ScheduledMission[]>([]);
  const [dueCount, setDueCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [expression, setExpression] = useState('weekdays at 08:30');
  const [target, setTarget] = useState('');
  const [preview, setPreview] = useState<ParsedSchedule | null>(null);
  const [previewError, setPreviewError] = useState('');
  const [saving, setSaving] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const loadGate = useRef(createRequestGate());
  const previewGate = useRef(createRequestGate());

  const load = useCallback(async () => {
    if (!available) return;
    const token = loadGate.current.next();
    setLoading(true);
    setError('');
    try {
      const res = await invoke<unknown>('scheduler_list');
      if (!loadGate.current.isCurrent(token)) return;
      setMissions(parseScheduledMissions(res));
      try {
        const due = await invoke<unknown>(
          'scheduler_due_missions',
          schedulerDuePayload(Date.now(), false),
        );
        if (loadGate.current.isCurrent(token) && Array.isArray(due)) {
          setDueCount(due.filter(m => m && typeof m === 'object').length);
        }
      } catch {
        if (loadGate.current.isCurrent(token)) setDueCount(null);
      }
    } catch (reason) {
      if (loadGate.current.isCurrent(token)) setError(String(reason));
    } finally {
      if (loadGate.current.isCurrent(token)) setLoading(false);
    }
  }, [available]);

  useEffect(() => {
    void load();
    return () => { loadGate.current.invalidate(); };
  }, [load]);

  useEffect(() => {
    const trimmed = expression.trim();
    if (!available || !trimmed) {
      setPreview(null);
      setPreviewError('');
      return;
    }
    const token = previewGate.current.next();
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const res = await invoke<unknown>('scheduler_parse', { expression: trimmed });
          if (!previewGate.current.isCurrent(token)) return;
          if (!res || typeof res !== 'object' || typeof (res as { summary?: unknown }).summary !== 'string') {
            throw new Error('Malformed schedule preview response.');
          }
          setPreview(res as ParsedSchedule);
          setPreviewError('');
        } catch (reason) {
          if (!previewGate.current.isCurrent(token)) return;
          setPreview(null);
          setPreviewError(String(reason));
        }
      })();
    }, 400);
    return () => clearTimeout(timer);
  }, [available, expression]);

  async function handleUpsert(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!available || saving) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const res = await invoke<unknown>(
        'scheduler_upsert',
        schedulerUpsertPayload({
          id: id.trim(),
          name: name.trim(),
          prompt: prompt.trim(),
          expression: expression.trim(),
          target: target.trim() || undefined,
        }),
      );
      const saved = parseScheduledMission(res);
      setNotice(`Saved routine '${saved.id}' — next run ${new Date(saved.nextRunMs).toISOString()}.`);
      void load();
    } catch (reason) {
      setError(String(reason));
    } finally {
      setSaving(false);
    }
  }

  async function handleToggle(mission: ScheduledMission) {
    if (!available || togglingId) return;
    setTogglingId(mission.id);
    setError('');
    setNotice('');
    try {
      const res = await invoke<unknown>(
        'scheduler_toggle',
        schedulerTogglePayload(mission.id, !mission.paused),
      );
      const updated = parseScheduledMission(res);
      setMissions(cur => cur.map(m => (m.id === updated.id ? updated : m)));
      void load();
    } catch (reason) {
      setError(String(reason));
    } finally {
      setTogglingId(null);
    }
  }

  return (
    <section className="kova-ops-panel" aria-labelledby="gov-scheduler-heading">
      <div className="kova-ops-head">
        <h2 id="gov-scheduler-heading">Routine scheduler</h2>
        <span className="kova-ops-meta">
          {missions.length} saved{dueCount !== null ? ` · ${dueCount} due now` : ''}
        </span>
      </div>
      {!available ? (
        <p role="status" className="ops-notice">Open the Tauri desktop app to manage scheduled routines.</p>
      ) : (
        <>
          {error && <div className="ops-alert" role="alert"><span>{error}</span></div>}
          {notice && <p className="ops-success" role="status">{notice}</p>}
          <form className="kova-ops-form" onSubmit={handleUpsert}>
            <div className="kova-ops-fields">
              <div className="kova-ops-field">
                <label htmlFor="sched-id">ID (letters, digits, - _)</label>
                <input id="sched-id" value={id} maxLength={64} placeholder="morning-brief" onChange={e => setId(e.target.value)} required />
              </div>
              <div className="kova-ops-field">
                <label htmlFor="sched-name">Name</label>
                <input id="sched-name" value={name} maxLength={80} placeholder="Morning brief" onChange={e => setName(e.target.value)} required />
              </div>
              <div className="kova-ops-field">
                <label htmlFor="sched-expression">Schedule</label>
                <input id="sched-expression" value={expression} maxLength={80} placeholder="every 15m · daily at 09:00 · weekdays at 08:30" onChange={e => setExpression(e.target.value)} required />
              </div>
              <div className="kova-ops-field">
                <label htmlFor="sched-target">Target (optional)</label>
                <input id="sched-target" value={target} maxLength={64} placeholder="notification (default), relay:<room>, job_queue" onChange={e => setTarget(e.target.value)} />
              </div>
              <div className="kova-ops-field">
                <label htmlFor="sched-prompt">Prompt</label>
                <input id="sched-prompt" value={prompt} maxLength={2000} placeholder="Summarize overnight relay activity" onChange={e => setPrompt(e.target.value)} required />
              </div>
            </div>
            {previewError && <p role="alert" className="kova-ops-meta">{previewError}</p>}
            {preview && !previewError && (
              <p role="status" className="kova-ops-meta">Preview: {preview.summary} ({preview.kind})</p>
            )}
            <div className="kova-ops-row">
              <button type="submit" className="kova-ops-primary" disabled={saving || !id.trim() || !expression.trim()}>
                {saving ? 'Saving.' : 'Save routine'}
              </button>
              <button type="button" className="ops-btn" disabled={loading} onClick={() => void load()}>
                {loading ? 'Refreshing.' : 'Refresh'}
              </button>
              <span className="ops-hint">No delete in the backend yet — Pause is the off switch.</span>
            </div>
          </form>

          {missions.length === 0 ? (
            <p className="kova-ops-meta" role="status">{loading ? 'Loading routines.' : 'No routines saved yet.'}</p>
          ) : (
            <div className="kova-ops-table-wrap">
              <table>
                <thead><tr><th>Name</th><th>Schedule</th><th>Target</th><th>Next run (UTC)</th><th>State</th><th></th></tr></thead>
                <tbody>
                  {missions.map(mission => (
                    <tr key={mission.id}>
                      <td>{mission.name}<br /><span className="kova-ops-meta">{mission.id}</span></td>
                      <td>{mission.schedule.summary}</td>
                      <td>{mission.target}</td>
                      <td>{new Date(mission.nextRunMs).toISOString()}</td>
                      <td>{mission.paused ? 'Paused' : 'Active'}</td>
                      <td>
                        <button
                          type="button"
                          className="ops-btn ops-btn--sm"
                          disabled={togglingId === mission.id}
                          aria-pressed={mission.paused}
                          onClick={() => void handleToggle(mission)}
                        >
                          {togglingId === mission.id ? 'Saving.' : mission.paused ? 'Resume' : 'Pause'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
