import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import {
  isWorkerJob,
  parseJobListResult,
  parseWorkerJob,
  formatEpochMs,
} from '../governorEvals';
import type { WorkerJob } from '../governorEvals';
import { EmptyState, LoadingSkeleton } from '../UiStates';
import { Icon } from './work-icons';
import './diagnostics.css';
import './ops.css';
import './ops-v1.css';

type JobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export default function Jobs({ workspaceId }: { workspaceId: string | null }) {
  const available = isTauri() && workspaceId != null;
  const [jobs, setJobs] = useState<WorkerJob[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [statusFilter, setStatusFilter] = useState<JobStatus | 'all'>('all');

  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [priority, setPriority] = useState('100');
  const [maxRetries, setMaxRetries] = useState('2');
  const [enqueueLoading, setEnqueueLoading] = useState(false);
  const [enqueueError, setEnqueueError] = useState('');

  const loadGate = useRef(0);

  const load = useCallback(async () => {
    if (!available) return;
    const token = ++loadGate.current;
    setLoading(true);
    setError('');
    try {
      const res = await invoke<unknown>('job_list', {
        workspaceId: workspaceId!,
        status: statusFilter === 'all' ? null : statusFilter,
      });
      if (loadGate.current !== token) return;
      const parsed = parseJobListResult(res);
      setJobs(parsed);
    } catch (reason) {
      if (loadGate.current !== token) return;
      setError(String(reason));
    } finally {
      if (loadGate.current === token) setLoading(false);
    }
  }, [available, workspaceId, statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => () => {
    loadGate.current += 1;
  }, []);

  const filtered = jobs.filter(j => statusFilter === 'all' || j.status === statusFilter);

  const statuses: JobStatus[] = ['queued', 'running', 'completed', 'failed', 'cancelled'];

  async function handleEnqueue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!available || enqueueLoading) return;
    setEnqueueLoading(true);
    setEnqueueError('');
    try {
      const res = await invoke<unknown>('job_enqueue', {
        workspaceId: workspaceId!,
        title: title.trim(),
        prompt: prompt.trim(),
        priority: Number(priority) || 100,
        maxRetries: maxRetries.trim() ? Number(maxRetries) : 2,
      });
      if (!isWorkerJob(res)) throw new Error('Malformed enqueue response.');
      setTitle('');
      setPrompt('');
      setPriority('100');
      setMaxRetries('2');
      void load();
    } catch (reason) {
      setEnqueueError(String(reason));
    } finally {
      setEnqueueLoading(false);
    }
  }

  async function handleClaim(id: number) {
    if (!available) return;
    try {
      const res = await invoke<unknown>('job_claim_next', {
        workspaceId: workspaceId!,
        agentId: 'kova-worker',
      });
      if (res === null || res === undefined) {
        setError('No queued job available to claim.');
        return;
      }
      if (!isWorkerJob(res)) throw new Error('Malformed claim response.');
      void load();
    } catch (reason) {
      setError(String(reason));
    }
  }

  async function handleComplete(id: number) {
    if (!available) return;
    try {
      const res = await invoke<unknown>('job_complete', { workspaceId, id });
      if (!isWorkerJob(res)) throw new Error('Malformed complete response.');
      void load();
    } catch (reason) {
      setError(String(reason));
    }
  }

  async function handleFail(id: number) {
    if (!available) return;
    const errorText = window.prompt('Enter failure reason:');
    if (errorText == null || errorText.trim() === '') return;
    try {
      const res = await invoke<unknown>('job_fail', { workspaceId, id, error: errorText.trim() });
      if (!isWorkerJob(res)) throw new Error('Malformed fail response.');
      void load();
    } catch (reason) {
      setError(String(reason));
    }
  }

  async function handleCancel(id: number) {
    if (!available) return;
    if (!window.confirm('Cancel this job?')) return;
    try {
      const res = await invoke<unknown>('job_cancel', { workspaceId, id });
      if (!isWorkerJob(res)) throw new Error('Malformed cancel response.');
      void load();
    } catch (reason) {
      setError(String(reason));
    }
  }

  function statusChip(status: JobStatus) {
    const active = statusFilter === status;
    return (
      <button
        key={status}
        type="button"
        className={`ops-btn ${active ? 'kova-ops-primary' : ''}`}
        onClick={() => setStatusFilter(status)}
        aria-pressed={active}
      >
        {status}
      </button>
    );
  }

  function statusBadge(status: JobStatus) {
    return <span className={`kova-ops-meta status-${status}`}>{status}</span>;
  }

  return (
    <main className="kova-diagnostics kova-ops ops-v1">
      <header>
        <div>
          <span className="ops-eyebrow">Operations · Job Queue</span>
          <h1>Async Worker Jobs</h1>
          <p>Priority-backed worker job queue with bounded retries. Jobs are routed to a model tier on enqueue and claimed by an available worker.</p>
        </div>
        <button type="button" className="ops-btn" disabled={!available || loading} onClick={() => void load()}>
          <Icon name="activity" size={15} />
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </header>

      {!available ? (
        <p role="status" className="ops-notice">Connect a workspace in Workspace settings to view the job queue.</p>
      ) : (
        <>
          {error && (
            <div className="ops-alert" role="alert">
              <span>Could not load job queue. {error}</span>
              <button type="button" className="ops-btn ops-btn--sm" onClick={() => void load()} disabled={loading}>
                Retry
              </button>
            </div>
          )}

          <section className="kova-ops-panel" aria-labelledby="jobs-queue-heading">
            <div className="kova-ops-head">
              <h2 id="jobs-queue-heading">Job queue</h2>
              <span className="kova-ops-meta">{filtered.length} jobs</span>
            </div>
            <p className="ops-hint">GitHub webhook default allowed label <span className="kova-ops-meta">kova-auto</span>. Callers can override labels per request.</p>
            <div className="kova-ops-row">
              {statuses.map(status => statusChip(status))}
              <span className="ops-hint">Filter jobs by status.</span>
            </div>
            {loading && !jobs.length ? (
              <LoadingSkeleton label="Loading jobs…" count={5} variant="row" />
            ) : filtered.length === 0 ? (
              <EmptyState
                title="No jobs in the queue."
                description={statusFilter === 'all'
                  ? 'Enqueue a job below to add it to the worker queue.'
                  : `No ${statusFilter} jobs found.`}
              />
            ) : (
              <div className="kova-ops-table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>ID</th>
                      <th>Title</th>
                      <th>Prompt</th>
                      <th>Status</th>
                      <th>Priority</th>
                      <th>Attempts</th>
                      <th>Model</th>
                      <th>Agent</th>
                      <th>Error</th>
                      <th>Created</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((job) => (
                      <tr key={job.id}>
                        <td><strong>#{job.id}</strong></td>
                        <td>{job.title}</td>
                        <td><code>{job.prompt.slice(0, 80)}{job.prompt.length > 80 ? '…' : ''}</code></td>
                        <td>{statusBadge(job.status)}</td>
                        <td>{job.priority}</td>
                        <td>{job.attempts}/{job.maxRetries}</td>
                        <td>{job.routedModel ?? '—'}</td>
                        <td>{job.assignedAgent ?? '—'}</td>
                        <td>{job.lastError ?? '—'}</td>
                        <td>{formatEpochMs(job.createdAt)}</td>
                        <td>
                          <div className="kova-ops-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                            {job.status === 'queued' && (
                              <button type="button" className="ops-btn ops-btn--sm" onClick={() => handleClaim(job.id)} disabled={loading}>
                                Claim
                              </button>
                            )}
                            {job.status === 'running' && (
                              <>
                                <button type="button" className="ops-btn ops-btn--sm" onClick={() => handleComplete(job.id)} disabled={loading}>
                                  Complete
                                </button>
                                <button type="button" className="ops-btn ops-btn--sm" onClick={() => handleFail(job.id)} disabled={loading}>
                                  Fail
                                </button>
                              </>
                            )}
                            {(job.status === 'queued' || job.status === 'running') && (
                              <button type="button" className="ops-btn ops-btn--sm" onClick={() => handleCancel(job.id)} disabled={loading}>
                                Cancel
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="kova-ops-panel" aria-labelledby="jobs-enqueue-heading">
            <div className="kova-ops-head">
              <h2 id="jobs-enqueue-heading">Enqueue job</h2>
              <span className="kova-ops-meta">Submit a new async worker job</span>
            </div>
            {enqueueError && <div className="ops-alert" role="alert"><span>{enqueueError}</span></div>}
            <form className="kova-ops-form" onSubmit={handleEnqueue}>
              <div className="kova-ops-fields">
                <div className="kova-ops-field">
                  <label htmlFor="job-title">Title</label>
                  <input id="job-title" value={title} placeholder="e.g. Process inbound events" onChange={e => setTitle(e.target.value)} required />
                </div>
                <div className="kova-ops-field">
                  <label htmlFor="job-prompt">Prompt / task</label>
                  <textarea id="job-prompt" value={prompt} placeholder="What should the worker do?" rows={3} onChange={e => setPrompt(e.target.value)} required />
                </div>
                <div className="kova-ops-field">
                  <label htmlFor="job-priority">Priority</label>
                  <input id="job-priority" type="number" value={priority} min="0" max="1000" onChange={e => setPriority(e.target.value)} />
                  <span className="ops-hint">Lower runs first.</span>
                </div>
                <div className="kova-ops-field">
                  <label htmlFor="job-max-retries">Max retries</label>
                  <input id="job-max-retries" type="number" value={maxRetries} min="0" max="10" onChange={e => setMaxRetries(e.target.value)} />
                  <span className="ops-hint">Bounded requeue attempts on failure.</span>
                </div>
              </div>
              <div className="kova-ops-row">
                <button type="submit" className="kova-ops-primary" disabled={enqueueLoading || !available}>
                  <Icon name="plus" size={14} />
                  {enqueueLoading ? 'Enqueuing…' : 'Enqueue job'}
                </button>
                <span className="ops-hint">Jobs are routed to a model tier automatically on enqueue.</span>
              </div>
            </form>
          </section>
        </>
      )}
    </main>
  );
}
