import { useEffect, useState } from 'react';
import { useStore, type Agent } from '@/store/store';

interface VerifyReport {
  ok: boolean;
  cwd: string;
  checks: Array<{
    name: string;
    ok: boolean;
    durationMs: number;
    summary: string;
    errors: Array<{ file: string; line?: number | null; message: string }>;
  }>;
}

interface WorktreeInfo {
  taskId: string;
  path: string;
  branch: string;
}

interface FileLease {
  taskId: string;
  agentId: string;
  patterns: string[];
  claimedAt: number;
}

interface HarnessViewProps {
  activeAgent?: Agent;
  onGoHome: () => void;
}

export function HarnessView({ activeAgent, onGoHome }: HarnessViewProps) {
  const enqueueMessage = useStore((s) => s.enqueueMessage);

  const [verifyReport, setVerifyReport] = useState<VerifyReport | null>(null);
  const [verifying, setVerifying] = useState(false);

  const [worktrees, setWorktrees] = useState<WorktreeInfo[]>([]);
  const [newTaskId, setNewTaskId] = useState('');
  const [wtErr, setWtErr] = useState<string | null>(null);

  const [leases, setLeases] = useState<FileLease[]>([]);
  const [leaseTask, setLeaseTask] = useState('');
  const [leaseGlobs, setLeaseGlobs] = useState('src/renderer/src/**');
  const [leaseErr, setLeaseErr] = useState<string | null>(null);

  const [budget, setBudget] = useState({ maxTurns: 40, maxMinutes: 30, maxCostUsd: 5 });
  const [budgetSaved, setBudgetSaved] = useState(false);

  const [blindGoal, setBlindGoal] = useState('');
  const [loopStatus, setLoopStatus] = useState<{ thrashing: boolean; pattern?: string | null; advice: string } | null>(null);

  const cth = window.cth as unknown as {
    harnessVerify?: (cwd?: string) => Promise<VerifyReport>;
    harnessWorktreeList?: (cwd?: string) => Promise<WorktreeInfo[]>;
    harnessWorktreeCreate?: (taskId: string, cwd?: string) => Promise<WorktreeInfo>;
    harnessWorktreeRemove?: (taskId: string, cwd?: string) => Promise<boolean>;
    harnessLeaseList?: () => Promise<FileLease[]>;
    harnessLeaseClaim?: (taskId: string, agentId: string, patterns: string[]) => Promise<FileLease[]>;
    harnessLeaseRelease?: (taskId: string) => Promise<FileLease[]>;
    harnessBudgetRead?: () => Promise<{ maxTurns: number; maxMinutes: number; maxCostUsd: number }>;
    harnessBudgetWrite?: (p: { maxTurns: number; maxMinutes: number; maxCostUsd: number }) => Promise<unknown>;
    harnessCheckLoop?: (history: string[]) => Promise<{ thrashing: boolean; pattern?: string | null; advice: string }>;
    gitDiffSummary?: (cwd?: string) => Promise<{ ok: boolean; status: string; diff: string }>;
  };

  useEffect(() => {
    void cth?.harnessWorktreeList?.(activeAgent?.cwd).then((w) => Array.isArray(w) && setWorktrees(w));
    void cth?.harnessLeaseList?.().then((l) => Array.isArray(l) && setLeases(l));
    void cth?.harnessBudgetRead?.().then((b) => b && setBudget(b));
  }, [activeAgent?.cwd]);

  const runVerify = () => {
    if (!cth?.harnessVerify) return;
    setVerifying(true);
    cth.harnessVerify(activeAgent?.cwd)
      .then((res) => { setVerifyReport(res); setVerifying(false); })
      .catch(() => setVerifying(false));
  };

  const createWorktree = () => {
    const id = newTaskId.trim();
    if (!id || !cth?.harnessWorktreeCreate) return;
    setWtErr(null);
    cth.harnessWorktreeCreate(id, activeAgent?.cwd)
      .then((wt) => {
        setWorktrees((prev) => [...prev, wt]);
        setNewTaskId('');
      })
      .catch((e) => setWtErr(e instanceof Error ? e.message : String(e)));
  };

  const removeWorktree = (id: string) => {
    if (!cth?.harnessWorktreeRemove) return;
    cth.harnessWorktreeRemove(id, activeAgent?.cwd)
      .then(() => setWorktrees((prev) => prev.filter((w) => w.taskId !== id)))
      .catch((e) => setWtErr(e instanceof Error ? e.message : String(e)));
  };

  const claimLease = () => {
    const taskId = leaseTask.trim() || `T-${Date.now().toString(36).slice(-4)}`;
    const patterns = leaseGlobs.split(',').map((s) => s.trim()).filter(Boolean);
    if (patterns.length === 0 || !cth?.harnessLeaseClaim) return;
    setLeaseErr(null);
    cth.harnessLeaseClaim(taskId, activeAgent?.id ?? 'orchestrator', patterns)
      .then((next) => { setLeases(next); setLeaseTask(''); })
      .catch((e) => setLeaseErr(e instanceof Error ? e.message : String(e)));
  };

  const releaseLease = (taskId: string) => {
    void cth?.harnessLeaseRelease?.(taskId).then((next) => Array.isArray(next) && setLeases(next));
  };

  const saveBudget = () => {
    void cth?.harnessBudgetWrite?.(budget).then(() => {
      setBudgetSaved(true);
      window.setTimeout(() => setBudgetSaved(false), 1800);
    });
  };

  const launchBlindReview = async () => {
    if (!activeAgent) return;
    const diff = await cth?.gitDiffSummary?.(activeAgent.cwd).catch(() => null);
    const body = [
      'BLIND REVIEW MODE — evaluate ONLY the goal and diff below (no builder chat history).',
      `Goal: ${blindGoal.trim() || 'Review current uncommitted changes for bugs, security issues, and missing tests.'}`,
      diff?.status ? `Changed files:\n${diff.status}` : '',
      diff?.diff ? `Diff:\n${diff.diff.slice(0, 8000)}` : 'Diff: (clean working tree or unavailable)'
    ].filter(Boolean).join('\n\n');
    enqueueMessage(activeAgent.id, body, { person: true });
    onGoHome();
  };

  const runLoopDemo = () => {
    void cth?.harnessCheckLoop?.(['edit:app.tsx', 'test:fail', 'edit:app.tsx', 'test:fail'])
      .then((res) => res && setLoopStatus(res));
  };

  return (
    <div className="ox-view">
      <div className="ox-view-head">
        <div>
          <h2>Harness Engine</h2>
          <p>Worktree isolation, verification gates, file-ownership leases, loop guard, budgets, and blind review.</p>
        </div>
        <button type="button" className="ox-send-btn" onClick={runVerify} disabled={verifying}>
          {verifying ? 'Running checks…' : 'Run Verification Gate'}
        </button>
      </div>

      {/* Verification Gate Result */}
      {verifyReport && (
        <div className="ox-info-card" style={{ cursor: 'default' }}>
          <div className="ox-info-top">
            <span className="ox-info-title">Verification Gate</span>
            <span className={`ox-status-pill ${verifyReport.ok ? 'active' : 'blocked'}`}>
              {verifyReport.ok ? 'All Green' : 'Failed'}
            </span>
          </div>
          <div className="ox-list" style={{ marginTop: 6 }}>
            {verifyReport.checks.map((c) => (
              <div key={c.name} className="ox-list-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
                <div className="ox-info-top">
                  <span style={{ fontWeight: 700, fontSize: 12.5 }}>{c.name}</span>
                  <span className="ox-id-pill">{c.ok ? 'PASS' : 'FAIL'} · {c.durationMs}ms</span>
                </div>
                {c.errors.length > 0 && (
                  <div className="ox-info-sub" style={{ fontFamily: 'var(--ox-mono)', fontSize: 11 }}>
                    {c.errors.slice(0, 6).map((err, i) => (
                      <div key={i}>{err.file}{err.line ? `:${err.line}` : ''} — {err.message}</div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="ox-card-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))' }}>
        {/* Git Worktree Isolation */}
        <div className="ox-info-card" style={{ cursor: 'default' }}>
          <div className="ox-info-top">
            <span className="ox-info-title">Git Worktree Isolation</span>
            <span className="ox-id-pill">{worktrees.length} active</span>
          </div>
          <div className="ox-info-sub">Run parallel tasks inside isolated `.ox-worktrees/&lt;task&gt;` branches.</div>
          <div className="ox-quick-row" style={{ marginTop: 8 }}>
            <input
              className="ox-input"
              style={{ height: 30, fontSize: 12 }}
              placeholder="task-id (e.g. feat-auth)"
              value={newTaskId}
              onChange={(e) => setNewTaskId(e.target.value)}
            />
            <button type="button" className="ox-btn-ghost" style={{ height: 30 }} onClick={createWorktree}>
              Create
            </button>
          </div>
          {wtErr && <div className="ox-info-sub" style={{ color: '#b45309' }}>{wtErr}</div>}
          <div className="ox-list" style={{ marginTop: 8 }}>
            {worktrees.map((w) => (
              <div key={w.taskId} className="ox-list-row" style={{ padding: '7px 10px' }}>
                <span style={{ fontFamily: 'var(--ox-mono)', fontSize: 11.5 }}>{w.branch}</span>
                <button type="button" className="ox-btn-ghost" style={{ height: 22, padding: '0 8px', fontSize: 11 }} onClick={() => removeWorktree(w.taskId)}>
                  Remove
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* File-Ownership Leases */}
        <div className="ox-info-card" style={{ cursor: 'default' }}>
          <div className="ox-info-top">
            <span className="ox-info-title">File-Ownership Leases</span>
            <span className="ox-id-pill">{leases.length} leased</span>
          </div>
          <div className="ox-info-sub">Prevent merge conflicts by reserving file globs per task.</div>
          <div className="ox-quick-row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
            <input className="ox-input" style={{ height: 30, fontSize: 12, maxWidth: 110 }} placeholder="task-id" value={leaseTask} onChange={(e) => setLeaseTask(e.target.value)} />
            <input className="ox-input" style={{ height: 30, fontSize: 12, minWidth: 140 }} placeholder="globs (comma sep)" value={leaseGlobs} onChange={(e) => setLeaseGlobs(e.target.value)} />
            <button type="button" className="ox-btn-ghost" style={{ height: 30 }} onClick={claimLease}>Claim</button>
          </div>
          {leaseErr && <div className="ox-info-sub" style={{ color: '#b45309' }}>{leaseErr}</div>}
          <div className="ox-chip-row" style={{ marginTop: 8 }}>
            {leases.map((l) => (
              <span key={l.taskId} className="ox-ctx-chip">
                <span>{l.taskId}: {l.patterns.join(', ')}</span>
                <button type="button" onClick={() => releaseLease(l.taskId)}>×</button>
              </span>
            ))}
          </div>
        </div>

        {/* Turn / Time / Cost Budgets */}
        <div className="ox-info-card" style={{ cursor: 'default' }}>
          <div className="ox-info-top">
            <span className="ox-info-title">Task Budgets</span>
            <span className="ox-id-pill">{budgetSaved ? 'Saved' : 'Active'}</span>
          </div>
          <div className="ox-info-sub">Hard caps per task persisted to `hive/budgets.json`.</div>
          <div className="ox-quick-row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
            <label style={{ fontSize: 11 }}>
              Turns
              <input type="number" className="ox-input" style={{ height: 28, width: 70, marginLeft: 4 }} value={budget.maxTurns} onChange={(e) => setBudget({ ...budget, maxTurns: Number(e.target.value) })} />
            </label>
            <label style={{ fontSize: 11 }}>
              Min
              <input type="number" className="ox-input" style={{ height: 28, width: 70, marginLeft: 4 }} value={budget.maxMinutes} onChange={(e) => setBudget({ ...budget, maxMinutes: Number(e.target.value) })} />
            </label>
            <label style={{ fontSize: 11 }}>
              $ Max
              <input type="number" step="0.5" className="ox-input" style={{ height: 28, width: 70, marginLeft: 4 }} value={budget.maxCostUsd} onChange={(e) => setBudget({ ...budget, maxCostUsd: Number(e.target.value) })} />
            </label>
            <button type="button" className="ox-btn-ghost" style={{ height: 28 }} onClick={saveBudget}>Save</button>
          </div>
        </div>

        {/* Blind Reviewer & Loop Guard */}
        <div className="ox-info-card" style={{ cursor: 'default' }}>
          <div className="ox-info-top">
            <span className="ox-info-title">Blind Reviewer &amp; Loop Guard</span>
            <span className="ox-status-pill active">Ready</span>
          </div>
          <div className="ox-info-sub">Send *only* goal + live git diff to catch bugs without builder bias.</div>
          <div className="ox-quick-row" style={{ marginTop: 8 }}>
            <input className="ox-input" style={{ height: 30, fontSize: 12 }} placeholder="Review goal…" value={blindGoal} onChange={(e) => setBlindGoal(e.target.value)} />
            <button type="button" className="ox-btn-ghost" style={{ height: 30 }} onClick={() => void launchBlindReview()}>Review Diff</button>
          </div>
          <div style={{ marginTop: 8, display: 'flex', gap: 8, alignItems: 'center' }}>
            <button type="button" className="ox-btn-ghost" style={{ height: 26, fontSize: 11 }} onClick={runLoopDemo}>Test Loop Guard</button>
            {loopStatus && (
              <span className="ox-info-sub" style={{ color: loopStatus.thrashing ? '#b45309' : 'var(--ox-ok)' }}>
                {loopStatus.thrashing ? `Detected: ${loopStatus.pattern}` : loopStatus.advice}
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
