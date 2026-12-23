import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import {
  formatBytes,
  formatDelta,
  formatEpochMs,
  isContextBenchmark,
  isEvalComparison,
  isEvalRun,
} from '../governorEvals';
import type { ContextBenchmark, EvalComparison, EvalRun } from '../governorEvals';
import './diagnostics.css';
import './ops.css';

export default function Evals() {
  const available = isTauri();
  const [runs, setRuns] = useState<EvalRun[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [repoCwd, setRepoCwd] = useState('');
  const [label, setLabel] = useState('');
  const [runningEval, setRunningEval] = useState(false);
  const [runningBench, setRunningBench] = useState(false);
  const [bench, setBench] = useState<ContextBenchmark | null>(null);

  const [baseId, setBaseId] = useState('');
  const [candidateId, setCandidateId] = useState('');
  const [comparison, setComparison] = useState<EvalComparison | null>(null);
  const [compareError, setCompareError] = useState('');

  const loadHistory = useCallback(async () => {
    if (!available) return;
    setLoading(true);
    setError('');
    try {
      const res = await invoke<unknown>('evals_history');
      const items = Array.isArray(res) ? res.filter(isEvalRun) : [];
      setRuns(items);
      if (items.length >= 2) {
        setCandidateId(cur => cur || items[0].id);
        setBaseId(cur => cur || items[1].id);
      } else if (items.length === 1) {
        setCandidateId(cur => cur || items[0].id);
      }
    } catch (reason) {
      setError(String(reason));
    } finally {
      setLoading(false);
    }
  }, [available]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  async function runEval(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!available || runningEval) return;
    setRunningEval(true);
    setError('');
    try {
      const res = await invoke<unknown>('evals_run', {
        repoCwd: repoCwd.trim() || null,
        label: label.trim() || null,
      });
      if (!isEvalRun(res)) throw new Error('Malformed eval run response.');
      setLabel('');
      await loadHistory();
      setCandidateId(res.id);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setRunningEval(false);
    }
  }

  async function runBenchmark() {
    if (!available || runningBench) return;
    setRunningBench(true);
    setError('');
    try {
      const res = await invoke<unknown>('evals_benchmark_context', {
        repoCwd: repoCwd.trim() || null,
      });
      if (!isContextBenchmark(res)) throw new Error('Malformed benchmark response.');
      setBench(res);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setRunningBench(false);
    }
  }

  async function compareRuns(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!available || !baseId || !candidateId) return;
    setCompareError('');
    try {
      const res = await invoke<unknown>('evals_compare', { baseId, candidateId });
      if (!isEvalComparison(res)) throw new Error('Malformed comparison response.');
      setComparison(res);
    } catch (reason) {
      setCompareError(String(reason));
    }
  }

  return <main className="kova-diagnostics kova-ops">
    <header>
      <div>
        <h1>Evals &amp; context benchmark</h1>
        <p>Run regression evals, benchmark cold vs cached repo maps, and compare runs side by side.</p>
      </div>
      <button type="button" disabled={!available || loading} onClick={() => void loadHistory()}>
        {loading ? 'Refreshing…' : 'Refresh'}
      </button>
    </header>

    {!available ? <p role="status">Open the Tauri desktop app to run evals and context benchmarks.</p> : <>
      <section className="kova-ops-panel" aria-labelledby="evals-run-heading">
        <div className="kova-ops-head">
          <h2 id="evals-run-heading">Run eval or context benchmark</h2>
        </div>
        {error && <p role="alert">{error}</p>}
        <form className="kova-ops-form" onSubmit={runEval}>
          <div className="kova-ops-fields">
            <div className="kova-ops-field">
              <label htmlFor="eval-label">Run label (optional)</label>
              <input id="eval-label" value={label} placeholder="baseline-v0.8.11" onChange={e => setLabel(e.target.value)} />
            </div>
            <div className="kova-ops-field">
              <label htmlFor="eval-cwd">Repository path (optional)</label>
              <input id="eval-cwd" value={repoCwd} placeholder="Current working directory" onChange={e => setRepoCwd(e.target.value)} />
            </div>
          </div>
          <div className="kova-ops-row">
            <button type="submit" className="kova-ops-primary" disabled={runningEval}>
              {runningEval ? 'Running eval…' : 'Run eval'}
            </button>
            <button type="button" disabled={runningBench} onClick={() => void runBenchmark()}>
              {runningBench ? 'Benchmarking…' : 'Benchmark context'}
            </button>
          </div>
        </form>

        {bench && <div className="kova-metrics" aria-label="Context benchmark results">
          <div><small>Files scanned</small><strong>{bench.filesScanned}</strong></div>
          <div><small>Repo map</small><strong>{formatBytes(bench.repoMapBytes)}</strong></div>
          <div><small>Cold call</small><strong>{bench.firstCallMs} ms</strong></div>
          <div><small>Cached call</small><strong>{bench.cachedCallMs} ms</strong></div>
          <div><small>Cache hit</small><strong>{bench.secondCallWasCached ? 'Yes' : 'No'}</strong></div>
          <div><small>Trim saved</small><strong>{bench.trimSavedPct.toFixed(1)}%</strong></div>
        </div>}
      </section>

      <section className="kova-ops-panel" aria-labelledby="evals-compare-heading">
        <div className="kova-ops-head">
          <h2 id="evals-compare-heading">Side-by-side comparison</h2>
        </div>
        {compareError && <p role="alert">{compareError}</p>}
        {runs.length < 2
          ? <p className="kova-ops-meta">Run at least two evals to compare deltas.</p>
          : <form className="kova-ops-form" onSubmit={compareRuns}>
            <div className="kova-ops-fields">
              <div className="kova-ops-field">
                <label htmlFor="eval-base">Base run</label>
                <select id="eval-base" value={baseId} onChange={e => setBaseId(e.target.value)}>
                  {runs.map(r => <option key={r.id} value={r.id}>{r.label} ({r.passRatePct.toFixed(0)}%)</option>)}
                </select>
              </div>
              <div className="kova-ops-field">
                <label htmlFor="eval-candidate">Candidate run</label>
                <select id="eval-candidate" value={candidateId} onChange={e => setCandidateId(e.target.value)}>
                  {runs.map(r => <option key={r.id} value={r.id}>{r.label} ({r.passRatePct.toFixed(0)}%)</option>)}
                </select>
              </div>
            </div>
            <div className="kova-ops-row">
              <button type="submit" className="kova-ops-primary">Compare runs</button>
            </div>
          </form>}
        {comparison && <div className="kova-metrics" aria-label="Comparison deltas">
          <div><small>Pass rate delta</small><strong>{formatDelta(comparison.passRateDeltaPct, '%')}</strong></div>
          <div><small>Duration delta</small><strong>{formatDelta(comparison.durationDeltaMs, ' ms', 0)}</strong></div>
          <div><small>Repo map delta</small><strong>{formatDelta(comparison.repoMapBytesDelta, ' B', 0)}</strong></div>
          <div><small>Trim saved delta</small><strong>{formatDelta(comparison.trimSavedDeltaPct, '%')}</strong></div>
        </div>}
      </section>

      <section className="kova-ops-panel" aria-labelledby="evals-history-heading">
        <div className="kova-ops-head">
          <h2 id="evals-history-heading">Eval history</h2>
          <span className="kova-ops-meta">{runs.length} runs</span>
        </div>
        {loading && !runs.length ? <p role="status">Loading eval history…</p>
          : runs.length === 0 ? <p className="kova-ops-meta">No eval runs recorded yet.</p>
          : <div className="kova-ops-table-wrap"><table>
            <thead>
              <tr><th>Label</th><th>Pass rate</th><th>Duration</th><th>Repo map</th><th>Trim saved</th><th>Ran at</th></tr>
            </thead>
            <tbody>{runs.map(r => <tr key={r.id} className={r.id === candidateId ? 'kova-ops-selected' : undefined}>
              <td><strong>{r.label}</strong></td>
              <td>{r.passed}/{r.total} ({r.passRatePct.toFixed(1)}%)</td>
              <td>{r.durationMs} ms</td>
              <td>{formatBytes(r.repoMapBytes)}</td>
              <td>{r.trimSavedPct.toFixed(1)}%</td>
              <td>{formatEpochMs(r.ranAt)}</td>
            </tr>)}</tbody>
          </table></div>}
      </section>
    </>}
  </main>;
}
