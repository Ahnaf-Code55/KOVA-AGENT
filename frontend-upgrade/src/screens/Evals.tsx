import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import {
  createRequestGate,
  contrastivePayload,
  formatBytes,
  formatDelta,
  formatEpochMs,
  isContextBenchmark,
  isContrastiveDecision,
  isEvalComparison,
  isEvalRun,
} from '../governorEvals';
import type { ContextBenchmark, ContrastiveDecision, EvalComparison, EvalRun } from '../governorEvals';
import { EmptyState, LoadingSkeleton } from '../UiStates';
import { EVAL_HISTORY_LIMIT, capList } from '../stressLimits';
import { Icon } from './work-icons';
import OpsPreviewGrid from './OpsPreviewGrid';
import './diagnostics.css';
import './ops.css';
import './ops-v1.css';
import './contrastive.css';

const signedDelta = new Intl.NumberFormat(undefined, { signDisplay: 'exceptZero', maximumFractionDigits: 12 });

export default function Evals() {
  const available = isTauri();
  const [runs, setRuns] = useState<EvalRun[]>([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [historyError, setHistoryError] = useState('');

  const [repoCwd, setRepoCwd] = useState('');
  const [label, setLabel] = useState('');
  const [runningEval, setRunningEval] = useState(false);
  const [runningBench, setRunningBench] = useState(false);
  const [bench, setBench] = useState<ContextBenchmark | null>(null);

  const [baseId, setBaseId] = useState('');
  const [candidateId, setCandidateId] = useState('');
  const [comparison, setComparison] = useState<EvalComparison | null>(null);
  const [comparing, setComparing] = useState(false);
  const [compareError, setCompareError] = useState('');
  const [baseline, setBaseline] = useState('');
  const [candidates, setCandidates] = useState<string[]>([]);
  const [costs, setCosts] = useState<Record<string, string>>({});
  const [decision, setDecision] = useState<ContrastiveDecision | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selectionError, setSelectionError] = useState('');

  const historyGate = useRef(createRequestGate());
  const compareGate = useRef(createRequestGate());
  const selectionGate = useRef(createRequestGate());

  function resetDecision() {
    selectionGate.current.invalidate();
    setSelecting(false);
    setDecision(null);
    setSelectionError('');
  }

  const loadHistory = useCallback(async () => {
    if (!available) return;
    const token = historyGate.current.next();
    setLoading(true);
    setHistoryError('');
    try {
      const res = await invoke<unknown>('evals_history');
      if (!historyGate.current.isCurrent(token)) return;
      const validated = Array.isArray(res) ? res.filter(isEvalRun) : [];
      const bounded = capList(validated, EVAL_HISTORY_LIMIT);
      const items = bounded.items;
      setRuns(items);
      setHistoryTotal(bounded.total);
      resetDecision();
      setBaseline(cur => items.some(r => r.id === cur) ? cur : '');
      setCandidates(cur => cur.filter(id => items.some(r => r.id === id)));
      setCandidateId(cur => (items.some(r => r.id === cur) ? cur : (items[0]?.id ?? '')));
      setBaseId(cur => (items.some(r => r.id === cur) ? cur : (items[1]?.id ?? items[0]?.id ?? '')));
    } catch (reason) {
      if (!historyGate.current.isCurrent(token)) return;
      setHistoryError(String(reason));
    } finally {
      if (historyGate.current.isCurrent(token)) setLoading(false);
    }
  }, [available]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  useEffect(() => () => {
    historyGate.current.invalidate();
    compareGate.current.invalidate();
    selectionGate.current.invalidate();
  }, []);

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
      setCandidateId(res.id);
      compareGate.current.invalidate();
      setComparing(false);
      setComparison(null);
      setCompareError('');
    await loadHistory();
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

  function changeBase(id: string) {
    setBaseId(id);
    compareGate.current.invalidate();
    setComparing(false);
    setComparison(null);
    setCompareError('');
  }

  function changeCandidate(id: string) {
    setCandidateId(id);
    compareGate.current.invalidate();
    setComparing(false);
    setComparison(null);
    setCompareError('');
  }

  async function compareRuns(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!available || !baseId || !candidateId || comparing) return;
    const token = compareGate.current.next();
    setComparing(true);
    setCompareError('');
    setComparison(null);
    try {
      const res = await invoke<unknown>('evals_compare', { baseId, candidateId });
      if (!compareGate.current.isCurrent(token)) return;
      if (!isEvalComparison(res)) throw new Error('Malformed comparison response.');
      setComparison(res);
    } catch (reason) {
      if (!compareGate.current.isCurrent(token)) return;
      setCompareError(String(reason));
    } finally {
      if (compareGate.current.isCurrent(token)) setComparing(false);
    }
  }

  const visibleComparison = comparison &&
    comparison.baseId === baseId &&
    comparison.candidateId === candidateId
    ? comparison
    : null;

  const payload = contrastivePayload(runs, baseline, candidates, costs);
  async function selectWinner(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!available || !payload || selecting) return;
    const token = selectionGate.current.next();
    setSelecting(true);
    setDecision(null);
    setSelectionError('');
    try {
      const res = await invoke<unknown>('harness_contrastive_select', payload);
      if (!selectionGate.current.isCurrent(token)) return;
      if (!isContrastiveDecision(res, candidates)) throw new Error('Malformed contrastive decision.');
      setDecision(res);
    } catch (reason) {
      if (selectionGate.current.isCurrent(token)) setSelectionError(String(reason));
    } finally {
      if (selectionGate.current.isCurrent(token)) setSelecting(false);
    }
  }

  function costField(id: string, name: string) {
    return <div className="kova-ops-field">
      <label htmlFor={`contrast-cost-${id}`}>{name} cost (USD)</label>
      <input id={`contrast-cost-${id}`} type="number" min="0" step="any" value={costs[id] ?? ''}
        onChange={e => { const value = e.target.value; setCosts(cur => ({ ...cur, [id]: value })); resetDecision(); }} />
    </div>;
  }

  return <main className="kova-diagnostics kova-ops ops-v1">
    <header>
      <div>
        <span className="ops-eyebrow">Operations · Evaluations</span>
        <h1>Evals &amp; context benchmark</h1>
        <p>Run regression evals, benchmark cold vs cached repo maps, and compare runs side by side.</p>
      </div>
      <button type="button" className="ops-btn" disabled={!available || loading} onClick={() => void loadHistory()}>
        <Icon name="activity" size={15} />
        {loading ? 'Refreshing…' : 'Refresh'}
      </button>
    </header>

    {!available ? <OpsPreviewGrid
      message="Open the Tauri desktop app to run regression evals, context benchmarks, and run comparisons."
      capabilities={[
        { icon: 'flask', title: 'Regression evals', description: 'Execute read-only eval suites against a local repository and save labeled runs.', command: 'evals_run' },
        { icon: 'activity', title: 'Context benchmark', description: 'Measure cold vs cached repo-map latency, outline bytes, and token trim savings.', command: 'evals_benchmark_context' },
        { icon: 'board', title: 'Side-by-side comparison', description: 'Compare pass rates, latency deltas, and regressions across saved history.', command: 'evals_compare' },
        { icon: 'shield', title: 'Contrastive routing', description: 'Record cost-aware routing decisions between candidate run configurations.', command: 'evals_select' },
      ]}
    /> : <>
      <section className="kova-ops-panel" aria-labelledby="evals-run-heading">
        <div className="kova-ops-head">
          <h2 id="evals-run-heading">Run eval or context benchmark</h2>
          <span className="kova-ops-meta">Stored in the local eval history</span>
        </div>
        {error && <div className="ops-alert" role="alert"><span>{error}</span></div>}
        <form className="kova-ops-form" onSubmit={runEval}>
          <div className="kova-ops-fields">
            <div className="kova-ops-field">
              <label htmlFor="eval-label">Run label (optional)</label>
              <input id="eval-label" value={label} placeholder="baseline" onChange={e => setLabel(e.target.value)} />
            </div>
            <div className="kova-ops-field">
              <label htmlFor="eval-cwd">Repository path (optional)</label>
              <input id="eval-cwd" value={repoCwd} placeholder="Current working directory" onChange={e => setRepoCwd(e.target.value)} />
            </div>
          </div>
          <div className="kova-ops-row">
            <button type="submit" className="kova-ops-primary" disabled={runningEval}>
              <Icon name="play" size={14} />
              {runningEval ? 'Running eval…' : 'Run eval'}
            </button>
            <button type="button" className="ops-btn" disabled={runningBench} onClick={() => void runBenchmark()}>
              <Icon name="activity" size={14} />
              {runningBench ? 'Benchmarking…' : 'Benchmark context'}
            </button>
            <span className="ops-hint">Both operations are read-only against the selected repository.</span>
          </div>
        </form>

        {bench && <div className="ops-metrics-block">
          <h3 className="ops-subheading">Context benchmark results</h3>
          <div className="kova-metrics" aria-label="Context benchmark results">
            <div><small>Files scanned</small><strong>{bench.filesScanned}</strong></div>
            <div><small>Repo map</small><strong>{formatBytes(bench.repoMapBytes)}</strong></div>
            <div><small>Cold call</small><strong>{bench.firstCallMs} ms</strong></div>
            <div><small>Cached call</small><strong>{bench.cachedCallMs} ms</strong></div>
            <div><small>Cache hit</small><strong>{bench.secondCallWasCached ? 'Yes' : 'No'}</strong></div>
            <div><small>Trim saved</small><strong>{bench.trimSavedPct.toFixed(1)}%</strong></div>
            {bench.outlineFirstCallMs != null && <>
              <div><small>Outline cold</small><strong>{bench.outlineFirstCallMs} ms</strong></div>
              <div><small>Outline cached</small><strong>{bench.outlineCachedCallMs ?? '—'} ms</strong></div>
              <div><small>Outline hit</small><strong>{bench.outlineSecondCallWasCached ? 'Yes' : 'No'}</strong></div>
              <div><small>Outline bytes</small><strong>{formatBytes(bench.outlineBytes ?? 0)}</strong></div>
              <div><small>Outline saved</small><strong>{bench.outlineSavedPct != null ? `${bench.outlineSavedPct.toFixed(1)}%` : '—'}</strong></div>
            </>}
          </div>
        </div>}

        {bench && (bench.outlineBytes !== undefined || bench.outlineSavedPct !== undefined || bench.discoveredContextFiles !== undefined) && <div className="ops-metrics-block">
          <h3 className="ops-subheading">Outline cache benchmark</h3>
          <div className="kova-metrics" aria-label="Outline cache benchmark">
            {bench.outlineBytes !== undefined && <div><small>Outline size</small><strong>{formatBytes(bench.outlineBytes)}</strong></div>}
            {bench.discoveredContextFiles !== undefined && <div><small>Discovered files</small><strong>{bench.discoveredContextFiles}</strong></div>}
            {bench.outlineSavedPct !== undefined && <div><small>Outline saved</small><strong>{bench.outlineSavedPct.toFixed(1)}%</strong></div>}
          </div>
        </div>}
      </section>

      <section className="kova-ops-panel" aria-labelledby="contrastive-heading">
        <div className="kova-ops-head">
          <h2 id="contrastive-heading">Contrastive eval picker</h2>
          <span className="kova-ops-meta">Propose → Probe → Compose</span>
        </div>
        {runs.length < 2 ? <p className="kova-ops-meta">Run at least two evals to select a winner.</p> :
          <form className="kova-ops-form" onSubmit={selectWinner}>
            <div className="kova-ops-fields">
              <div className="kova-ops-field">
                <label htmlFor="contrast-baseline">Baseline run</label>
                <select id="contrast-baseline" value={baseline} onChange={e => {
                  const id = e.target.value;
                  setBaseline(id);
                  setCandidates(cur => cur.filter(candidate => candidate !== id));
                  resetDecision();
                }}>
                  <option value="">Choose a baseline</option>
                  {runs.map(r => <option key={r.id} value={r.id}>{r.label} ({r.passRatePct}% pass)</option>)}
                </select>
              </div>
              {baseline && costField(baseline, 'Baseline')}
            </div>
            {baseline && <fieldset className="contrast-candidates">
              <legend>Candidate runs</legend>
              {runs.filter(r => r.id !== baseline).map(r => <div key={r.id} className="contrast-candidate">
                <label><input type="checkbox" aria-label={`Include ${r.label}`} checked={candidates.includes(r.id)}
                  onChange={e => {
                    const checked = e.target.checked;
                    setCandidates(cur => checked ? [...cur, r.id] : cur.filter(id => id !== r.id));
                    resetDecision();
                  }} /> {r.label} · {r.passRatePct}% pass · {r.durationMs} ms</label>
                {candidates.includes(r.id) && costField(r.id, r.label)}
              </div>)}
            </fieldset>}
            <p className="ops-hint">Enter the measured USD cost for each selected run. Eval history does not record cost.</p>
            <div className="kova-ops-row">
              <button type="submit" className="kova-ops-primary" disabled={!payload || selecting}>
                {selecting ? 'Selecting…' : 'Select contrastive winner'}
              </button>
            </div>
          </form>}
        {selectionError && <div className="ops-alert" role="alert">{selectionError}</div>}
        {decision && <div className="ops-metrics-block" role="status">
          <h3 className="ops-subheading">{decision.improved
            ? `Winning candidate: ${runs.find(r => r.id === decision.winnerId)?.label}`
            : 'No candidate beat baseline; keeping baseline'}</h3>
          {decision.improved && <div className="kova-metrics">
            <div><small>Pass rate delta</small><strong>{signedDelta.format(decision.passRateDeltaPct)} pp</strong></div>
            <div><small>Cost delta (USD)</small><strong>{signedDelta.format(decision.costDeltaUsd)} USD</strong></div>
          </div>}
          <p className="kova-ops-meta">{decision.reason}</p>
        </div>}
      </section>

      <section className="kova-ops-panel" aria-labelledby="evals-compare-heading">
        <div className="kova-ops-head">
          <h2 id="evals-compare-heading">Side-by-side comparison</h2>
          <span className="kova-ops-meta">Pick a base and a candidate run</span>
        </div>
        {compareError && <div className="ops-alert" role="alert"><span>{compareError}</span></div>}
        {runs.length < 2
          ? <p className="kova-ops-meta">Run at least two evals to compare deltas.</p>
          : <form className="kova-ops-form" onSubmit={compareRuns}>
            <div className="kova-ops-fields">
              <div className="kova-ops-field">
                <label htmlFor="eval-base">Base run</label>
                <select id="eval-base" value={baseId} onChange={e => changeBase(e.target.value)}>
                  {runs.map(r => <option key={r.id} value={r.id}>{r.label} ({r.passRatePct.toFixed(0)}%)</option>)}
                </select>
              </div>
              <div className="kova-ops-field">
                <label htmlFor="eval-candidate">Candidate run</label>
                <select id="eval-candidate" value={candidateId} onChange={e => changeCandidate(e.target.value)}>
                  {runs.map(r => <option key={r.id} value={r.id}>{r.label} ({r.passRatePct.toFixed(0)}%)</option>)}
                </select>
              </div>
            </div>
            <div className="kova-ops-row">
              <button type="submit" className="kova-ops-primary" disabled={comparing}>
                <Icon name="layers" size={14} />
                {comparing ? 'Comparing…' : 'Compare runs'}
              </button>
            </div>
          </form>}
        {visibleComparison && <div className="ops-metrics-block">
          <h3 className="ops-subheading">Comparison deltas</h3>
          <div className="kova-metrics" aria-label="Comparison deltas">
            <div><small>Pass rate delta</small><strong>{formatDelta(visibleComparison.passRateDeltaPct, '%')}</strong></div>
            <div><small>Duration delta</small><strong>{formatDelta(visibleComparison.durationDeltaMs, ' ms', 0)}</strong></div>
            <div><small>Repo map delta</small><strong>{formatDelta(visibleComparison.repoMapBytesDelta, ' B', 0)}</strong></div>
            <div><small>Trim saved delta</small><strong>{formatDelta(visibleComparison.trimSavedDeltaPct, '%')}</strong></div>
          </div>
        </div>}
      </section>

      <section className="kova-ops-panel" aria-labelledby="evals-history-heading">
        <div className="kova-ops-head">
          <h2 id="evals-history-heading">Eval history</h2>
          <span className="kova-ops-meta">{runs.length} runs{historyTotal > runs.length ? ` · showing newest ${runs.length} of ${historyTotal}` : ''}</span>
        </div>
        {historyError && <div className="ops-alert" role="alert">
          <span>Could not load eval history. {historyError}</span>
          <button type="button" className="ops-btn ops-btn--sm" onClick={() => void loadHistory()} disabled={loading}>Retry history</button>
        </div>}
        {loading && !runs.length ? <LoadingSkeleton label="Loading eval history…" count={3} variant="row" />
          : runs.length === 0 ? <EmptyState title="No eval runs recorded yet." description="Run a benchmark above to populate the history." />
          : <div className="kova-ops-table-wrap"><table>
            <thead>
              <tr><th>Label</th><th>Pass rate</th><th>Duration</th><th>Repo map</th><th>Trim saved</th><th>Ran at</th></tr>
            </thead>
            <tbody>{runs.map(r => <tr key={r.id} className={r.id === candidateId ? 'kova-ops-selected' : undefined}>
              <td>
                <strong>{r.label}</strong>
                {r.cases.length > 0 && <details className="kova-ops-cases">
                  <summary>{r.cases.filter(c => c.ok).length}/{r.cases.length} cases</summary>
                  <ul>{r.cases.map((c, index) => <li key={`${c.name}-${index}`}>
                    {c.ok ? '✓ passed' : '✗ failed'}: <code>{c.name}</code> — {c.detail} ({c.durationMs} ms)
                  </li>)}</ul>
                </details>}
              </td>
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
