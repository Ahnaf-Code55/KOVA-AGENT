import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import {
  createRequestGate,
  formatEpochMs,
  isAgentBreaker,
  isBudgetCheckResult,
  isCliStatus,
  isReflectionEntry,
  parseBudgetConfig,
} from '../governorEvals';
import type {
  AgentBreaker,
  BudgetCheckResult,
  BudgetConfig,
  CliStatus,
  ReflectionEntry,
} from '../governorEvals';
import { Icon } from './work-icons';
import './diagnostics.css';
import './ops.css';
import './ops-v1.css';

export default function Governor() {
  const available = isTauri();
  const [breakers, setBreakers] = useState<AgentBreaker[]>([]);
  const [breakersLoading, setBreakersLoading] = useState(false);
  const [breakersError, setBreakersError] = useState('');
  const [resettingAgent, setResettingAgent] = useState<string | null>(null);

  const [clis, setClis] = useState<CliStatus[]>([]);
  const [cliLoading, setCliLoading] = useState(false);
  const [cliError, setCliError] = useState('');

  const [budget, setBudget] = useState<BudgetConfig>({ maxTurns: 40, maxMinutes: 30, maxCostUsd: 5 });
  const [budgetMessage, setBudgetMessage] = useState('');
  const [budgetError, setBudgetError] = useState('');
  const [savingBudget, setSavingBudget] = useState(false);

  const [usedTurns, setUsedTurns] = useState('12');
  const [usedMinutes, setUsedMinutes] = useState('8');
  const [usedCost, setUsedCost] = useState('1.2');
  const [budgetCheck, setBudgetCheck] = useState<BudgetCheckResult | null>(null);
  const [checkingBudget, setCheckingBudget] = useState(false);

  const [reflections, setReflections] = useState<ReflectionEntry[]>([]);
  const [reflectionsLoading, setReflectionsLoading] = useState(false);
  const [reflectionsError, setReflectionsError] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchDomain, setSearchDomain] = useState('');

  const [taskId, setTaskId] = useState('');
  const [agentId, setAgentId] = useState('');
  const [domain, setDomain] = useState('');
  const [outcome, setOutcome] = useState('win');
  const [lesson, setLesson] = useState('');
  const [addingReflection, setAddingReflection] = useState(false);
  const [reflectionNotice, setReflectionNotice] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const breakersGate = useRef(createRequestGate());
  const clisGate = useRef(createRequestGate());
  const budgetGate = useRef(createRequestGate());
  const budgetCheckGate = useRef(createRequestGate());
  const reflectionsGate = useRef(createRequestGate());

  function clearBudgetCheck() {
    budgetCheckGate.current.invalidate();
    setBudgetCheck(null);
    setCheckingBudget(false);
  }

  const loadBreakers = useCallback(async () => {
    if (!available) return;
    const token = breakersGate.current.next();
    setBreakersLoading(true);
    setBreakersError('');
    try {
      const res = await invoke<unknown>('harness_breaker_status');
      if (!breakersGate.current.isCurrent(token)) return;
      setBreakers(Array.isArray(res) ? res.filter(isAgentBreaker) : []);
    } catch (reason) {
      if (!breakersGate.current.isCurrent(token)) return;
      setBreakersError(String(reason));
    } finally {
      if (breakersGate.current.isCurrent(token)) setBreakersLoading(false);
    }
  }, [available]);

  const loadClis = useCallback(async () => {
    if (!available) return;
    const token = clisGate.current.next();
    setCliLoading(true);
    setCliError('');
    try {
      const res = await invoke<unknown>('harness_cli_status');
      if (!clisGate.current.isCurrent(token)) return;
      setClis(Array.isArray(res) ? res.filter(isCliStatus) : []);
    } catch (reason) {
      if (!clisGate.current.isCurrent(token)) return;
      setCliError(String(reason));
    } finally {
      if (clisGate.current.isCurrent(token)) setCliLoading(false);
    }
  }, [available]);

  const loadBudget = useCallback(async () => {
    if (!available) return;
    const token = budgetGate.current.next();
    setBudgetError('');
    try {
      const res = await invoke<unknown>('harness_budget_read');
      if (!budgetGate.current.isCurrent(token)) return;
      setBudget(parseBudgetConfig(res));
    } catch (reason) {
      if (!budgetGate.current.isCurrent(token)) return;
      setBudgetError(String(reason));
    }
  }, [available]);

  const loadReflections = useCallback(async (query: string, domainFilter: string) => {
    if (!available) return;
    const token = reflectionsGate.current.next();
    setReflectionsLoading(true);
    setReflectionsError('');
    try {
      const res = await invoke<unknown>('harness_reflection_search', {
        query: query.trim() || null,
        domain: domainFilter.trim() || null,
        limit: 25,
      });
      if (!reflectionsGate.current.isCurrent(token)) return;
      setReflections(Array.isArray(res) ? res.filter(isReflectionEntry) : []);
    } catch (reason) {
      if (!reflectionsGate.current.isCurrent(token)) return;
      setReflectionsError(String(reason));
    } finally {
      if (reflectionsGate.current.isCurrent(token)) setReflectionsLoading(false);
    }
  }, [available]);

  useEffect(() => {
    if (!available) return;
    // Mount loads once. Filter inputs deliberately do not re-run these loaders.
    void loadBreakers();
    void loadClis();
    void loadBudget();
    void loadReflections('', '');
    return () => {
      breakersGate.current.invalidate();
      clisGate.current.invalidate();
      budgetGate.current.invalidate();
      budgetCheckGate.current.invalidate();
      reflectionsGate.current.invalidate();
    };
  }, [available, loadBreakers, loadClis, loadBudget, loadReflections]);

  async function refreshAll() {
    if (!available || refreshing) return;
    setRefreshing(true);
    setBudgetMessage('');
    try {
      await Promise.all([
        loadBreakers(),
        loadClis(),
        loadBudget(),
        loadReflections(searchQuery, searchDomain),
      ]);
    } finally {
      setRefreshing(false);
    }
  }

  async function resetBreaker(id: string) {
    if (!available || resettingAgent) return;
    setResettingAgent(id);
    setBreakersError('');
    try {
      await invoke('harness_breaker_reset', { agentId: id });
      await loadBreakers();
    } catch (reason) {
      setBreakersError(`Could not reset ${id}: ${String(reason)}`);
    } finally {
      setResettingAgent(null);
    }
  }

  async function saveBudget(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!available || savingBudget) return;
    setSavingBudget(true);
    setBudgetMessage('');
    setBudgetError('');
    try {
      const payload = {
        maxTurns: Number(budget.maxTurns),
        maxMinutes: Number(budget.maxMinutes),
        maxCostUsd: Number(budget.maxCostUsd),
      };
      if (!Number.isFinite(payload.maxTurns) || payload.maxTurns <= 0) {
        throw new Error('Max turns must be a positive number.');
      }
      if (!Number.isFinite(payload.maxMinutes) || payload.maxMinutes <= 0) {
        throw new Error('Max minutes must be a positive number.');
      }
      if (!Number.isFinite(payload.maxCostUsd) || payload.maxCostUsd <= 0) {
        throw new Error('Max cost USD must be a positive number.');
      }
      // Ignore any read or preflight check that started before this save.
      budgetGate.current.invalidate();
      clearBudgetCheck();
      await invoke('harness_budget_write', { payload });
      budgetGate.current.invalidate();
      clearBudgetCheck();
      setBudget(payload);
      setBudgetMessage('Budget limits saved.');
    } catch (reason) {
      setBudgetError(String(reason));
    } finally {
      setSavingBudget(false);
    }
  }

  async function runBudgetCheck(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!available || checkingBudget) return;
    const token = budgetCheckGate.current.next();
    setCheckingBudget(true);
    setBudgetError('');
    try {
      const res = await invoke<unknown>('harness_budget_check', {
        usedTurns: Math.max(0, Math.trunc(Number(usedTurns) || 0)),
        usedMinutes: Math.max(0, Number(usedMinutes) || 0),
        usedCostUsd: Math.max(0, Number(usedCost) || 0),
      });
      if (!budgetCheckGate.current.isCurrent(token)) return;
      if (!isBudgetCheckResult(res)) throw new Error('Malformed budget check response.');
      setBudgetCheck(res);
    } catch (reason) {
      if (!budgetCheckGate.current.isCurrent(token)) return;
      setBudgetError(String(reason));
    } finally {
      if (budgetCheckGate.current.isCurrent(token)) setCheckingBudget(false);
    }
  }

  async function searchReflections(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!available) return;
    await loadReflections(searchQuery, searchDomain);
  }

  async function addReflection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!available || addingReflection) return;
    if (!taskId.trim() || !agentId.trim() || !domain.trim() || !lesson.trim()) {
      setReflectionsError('Task ID, agent ID, domain, and lesson are required.');
      return;
    }
    setAddingReflection(true);
    setReflectionsError('');
    setReflectionNotice('');
    try {
      await invoke('harness_reflection_add', {
        taskId: taskId.trim(),
        agentId: agentId.trim(),
        domain: domain.trim(),
        outcome: outcome.trim() || 'note',
        lesson: lesson.trim(),
      });
      setTaskId('');
      setLesson('');
      setReflectionNotice('Reflection saved to Harness² memory.');
      await loadReflections(searchQuery, searchDomain);
    } catch (reason) {
      setReflectionsError(String(reason));
    } finally {
      setAddingReflection(false);
    }
  }

  const turnsPct = budget.maxTurns > 0
    ? Math.min(100, Math.round(((Number(usedTurns) || 0) / budget.maxTurns) * 100))
    : 0;

  return <main className="kova-diagnostics kova-ops ops-v1">
    <header>
      <div>
        <span className="ops-eyebrow">Operations · Governance</span>
        <h1>Governor &amp; CLI readiness</h1>
        <p>Circuit breakers, budget preflight limits, Harness² reflections, and local CLI availability.</p>
      </div>
      <button type="button" className="ops-btn" disabled={!available || refreshing} onClick={() => void refreshAll()}>
        <Icon name="activity" size={15} />
        {refreshing ? 'Refreshing…' : 'Refresh'}
      </button>
    </header>

    {!available ? <p role="status" className="ops-notice">Open the Tauri desktop app to inspect live harness breakers, budgets, and local CLIs.</p> : <>
      <section className="kova-ops-panel" aria-labelledby="gov-breakers-heading">
        <div className="kova-ops-head">
          <h2 id="gov-breakers-heading">Agent circuit breakers</h2>
          <span className="kova-ops-meta">{breakers.length} tracked</span>
        </div>
        {breakersError && <div className="ops-alert" role="alert">
          <span>{breakersError}</span>
          <button type="button" className="ops-btn ops-btn--sm" onClick={() => void loadBreakers()} disabled={breakersLoading}>Retry breakers</button>
        </div>}
        {breakersLoading && !breakers.length ? <div className="ops-loading" role="status">
          <p className="ops-loading-label">Loading circuit breakers…</p>
          <div className="kova-ops-grid" aria-hidden="true">
            {[0, 1, 2].map(item => <span className="ops-skeleton ops-skeleton--card" key={item} />)}
          </div>
        </div>
          : breakers.length === 0 ? <p className="kova-ops-meta">No breaker state recorded yet. Breakers trip automatically when an agent hits consecutive failures.</p>
          : <div className="kova-ops-grid">{breakers.map(b => <article className="kova-ops-card" key={b.agentId}>
            <div className="kova-ops-card-head">
              <strong>{b.agentId}</strong>
              <span className="kova-ops-badge" data-state={b.state}>{b.state.replace('_', ' ')}</span>
            </div>
            <p className="kova-ops-meta">
              <span>Failures: {b.consecutiveFailures}/{b.maxFailures}</span>
              <span>Cooldown: {Math.round(b.cooldownMs / 1000)}s</span>
            </p>
            <p className="kova-ops-meta">Updated {formatEpochMs(b.updatedAtMs)}</p>
            <button type="button" className="ops-btn ops-btn--sm" disabled={resettingAgent === b.agentId} onClick={() => void resetBreaker(b.agentId)}>
              {resettingAgent === b.agentId ? 'Resetting…' : 'Reset breaker'}
            </button>
          </article>)}</div>}
      </section>

      <section className="kova-ops-panel" aria-labelledby="gov-cli-heading">
        <div className="kova-ops-head">
          <h2 id="gov-cli-heading">Local CLI readiness</h2>
          <span className="kova-ops-meta">{clis.filter(c => c.available).length}/{clis.length} available</span>
        </div>
        {cliError && <div className="ops-alert" role="alert">
          <span>{cliError}</span>
          <button type="button" className="ops-btn ops-btn--sm" onClick={() => void loadClis()} disabled={cliLoading}>Retry CLIs</button>
        </div>}
        {cliLoading && !clis.length ? <div className="ops-loading" role="status">
          <p className="ops-loading-label">Checking local CLIs…</p>
          <div className="kova-ops-grid" aria-hidden="true">
            {[0, 1, 2, 3].map(item => <span className="ops-skeleton ops-skeleton--card" key={item} />)}
          </div>
        </div>
          : clis.length === 0 ? <p className="kova-ops-meta">No local CLI status reported.</p>
          : <div className="kova-ops-grid">{clis.map(c => <article className="kova-ops-card" key={c.name}>
            <div className="kova-ops-card-head">
              <strong>{c.name}</strong>
              <span className="kova-ops-badge" data-state={c.available ? 'available' : 'missing'}>
                {c.available ? 'Ready' : 'Missing'}
              </span>
            </div>
          </article>)}</div>}
      </section>

      <section className="kova-ops-panel" aria-labelledby="gov-budget-heading">
        <div className="kova-ops-head">
          <h2 id="gov-budget-heading">Budget guardrails &amp; preflight check</h2>
          <span className="kova-ops-meta">Limits apply per harness run</span>
        </div>
        {budgetError && <div className="ops-alert" role="alert"><span>{budgetError}</span></div>}
        {budgetMessage && <p className="ops-success" role="status">{budgetMessage}</p>}
        <div className="ops-budget-grid">
          <div className="ops-subpanel">
            <h3>Budget limits</h3>
            <form className="kova-ops-form" onSubmit={saveBudget}>
              <div className="kova-ops-fields">
                <div className="kova-ops-field">
                  <label htmlFor="budget-turns">Max turns</label>
                  <input id="budget-turns" type="number" min={1} value={budget.maxTurns} disabled={savingBudget}
                    onChange={e => { setBudget(b => ({ ...b, maxTurns: Number(e.target.value) })); setBudgetMessage(''); clearBudgetCheck(); }} />
                </div>
                <div className="kova-ops-field">
                  <label htmlFor="budget-minutes">Max minutes</label>
                  <input id="budget-minutes" type="number" min={1} step="0.5" value={budget.maxMinutes} disabled={savingBudget}
                    onChange={e => { setBudget(b => ({ ...b, maxMinutes: Number(e.target.value) })); setBudgetMessage(''); clearBudgetCheck(); }} />
                </div>
                <div className="kova-ops-field">
                  <label htmlFor="budget-cost">Max cost (USD)</label>
                  <input id="budget-cost" type="number" min={0.1} step="0.1" value={budget.maxCostUsd} disabled={savingBudget}
                    onChange={e => { setBudget(b => ({ ...b, maxCostUsd: Number(e.target.value) })); setBudgetMessage(''); clearBudgetCheck(); }} />
                </div>
              </div>
              <div className="kova-ops-row">
                <button type="submit" className="kova-ops-primary" disabled={savingBudget}>
                  <Icon name="shield" size={14} />
                  {savingBudget ? 'Saving…' : 'Save limits'}
                </button>
                <span className="ops-hint">Fields lock while limits are saving.</span>
              </div>
            </form>
          </div>

          <div className="ops-subpanel">
            <h3>Preflight check</h3>
            <form className="kova-ops-form" onSubmit={runBudgetCheck}>
              <div className="kova-ops-fields">
                <div className="kova-ops-field">
                  <label htmlFor="check-turns">Simulated turns used</label>
                  <input id="check-turns" type="number" min={0} value={usedTurns}
                    onChange={e => { setUsedTurns(e.target.value); clearBudgetCheck(); }} />
                </div>
                <div className="kova-ops-field">
                  <label htmlFor="check-minutes">Simulated minutes used</label>
                  <input id="check-minutes" type="number" min={0} step="0.5" value={usedMinutes}
                    onChange={e => { setUsedMinutes(e.target.value); clearBudgetCheck(); }} />
                </div>
                <div className="kova-ops-field">
                  <label htmlFor="check-cost">Simulated cost (USD)</label>
                  <input id="check-cost" type="number" min={0} step="0.1" value={usedCost}
                    onChange={e => { setUsedCost(e.target.value); clearBudgetCheck(); }} />
                </div>
              </div>
              <div className="kova-ops-meter" role="progressbar" aria-label="Turn usage" aria-valuenow={turnsPct} aria-valuemin={0} aria-valuemax={100}>
                <span style={{ width: `${turnsPct}%` }} />
              </div>
              <div className="kova-ops-row">
                <button type="submit" className="ops-btn" disabled={checkingBudget}>
                  {checkingBudget ? 'Checking…' : 'Check preflight'}
                </button>
                {budgetCheck && <>
                  <span className="kova-ops-badge" data-state={budgetCheck.status}>{budgetCheck.status}</span>
                  <span className="kova-ops-meta">{budgetCheck.reason}</span>
                </>}
              </div>
            </form>
          </div>
        </div>
      </section>

      <section className="kova-ops-panel" aria-labelledby="gov-reflections-heading">
        <div className="kova-ops-head">
          <h2 id="gov-reflections-heading">Harness² reflections</h2>
          <span className="kova-ops-meta">{reflections.length} shown</span>
        </div>
        {reflectionsError && <div className="ops-alert" role="alert">
          <span>{reflectionsError}</span>
          <button type="button" className="ops-btn ops-btn--sm" onClick={() => void loadReflections(searchQuery, searchDomain)} disabled={reflectionsLoading}>Retry reflections</button>
        </div>}
        {reflectionNotice && <p className="ops-success" role="status">{reflectionNotice}</p>}
        <form className="kova-ops-row ops-search-row" onSubmit={searchReflections}>
          <input aria-label="Search reflections" placeholder="Search lessons…" value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)} style={{ flex: '1 1 200px' }} />
          <input aria-label="Filter by domain" placeholder="Domain (e.g. rust)" value={searchDomain}
            onChange={e => setSearchDomain(e.target.value)} style={{ flex: '0 1 180px' }} />
          <button type="submit" className="ops-btn" aria-busy={reflectionsLoading}>
            <Icon name="search" size={14} />
            {reflectionsLoading ? 'Searching…' : 'Search'}
          </button>
        </form>

        <form className="kova-ops-form ops-reflection-form" onSubmit={addReflection}>
          <div className="kova-ops-fields">
            <div className="kova-ops-field">
              <label htmlFor="refl-task">Task ID</label>
              <input id="refl-task" value={taskId} placeholder="issue-25" onChange={e => setTaskId(e.target.value)} />
            </div>
            <div className="kova-ops-field">
              <label htmlFor="refl-agent">Agent ID</label>
              <input id="refl-agent" value={agentId} placeholder="kova-lead" onChange={e => setAgentId(e.target.value)} />
            </div>
            <div className="kova-ops-field">
              <label htmlFor="refl-domain">Domain</label>
              <input id="refl-domain" value={domain} placeholder="rust-backend" onChange={e => setDomain(e.target.value)} />
            </div>
            <div className="kova-ops-field">
              <label htmlFor="refl-outcome">Outcome</label>
              <select id="refl-outcome" value={outcome} onChange={e => setOutcome(e.target.value)}>
                <option value="win">win</option>
                <option value="regression">regression</option>
                <option value="note">note</option>
              </select>
            </div>
          </div>
          <div className="kova-ops-field">
            <label htmlFor="refl-lesson">Lesson learned</label>
            <textarea id="refl-lesson" rows={2} value={lesson} placeholder="Short reusable lesson…"
              onChange={e => setLesson(e.target.value)} />
          </div>
          <div className="kova-ops-row">
            <button type="submit" className="kova-ops-primary" disabled={addingReflection}>
              <Icon name="plus" size={14} />
              {addingReflection ? 'Saving…' : 'Add reflection'}
            </button>
          </div>
        </form>

        {reflectionsLoading && !reflections.length
          ? <div className="ops-loading" role="status" style={{ marginTop: 12 }}>
            <p className="ops-loading-label">Loading reflections…</p>
            <div className="ops-skeleton-stack" aria-hidden="true">
              <span className="ops-skeleton ops-skeleton--row" />
              <span className="ops-skeleton ops-skeleton--row" />
            </div>
          </div>
          : reflections.length === 0
            ? <p className="kova-ops-meta" style={{ marginTop: 12 }}>No reflections match this filter yet.</p>
            : <ul className="kova-ops-list">{reflections.map(r => <li key={r.id}>
              <div className="kova-ops-card-head">
                <strong>{r.domain} · {r.taskId}</strong>
                <span className="kova-ops-meta">{r.agentId} · {r.outcome} · {formatEpochMs(r.createdAt)}</span>
              </div>
              <p>{r.lesson}</p>
            </li>)}</ul>}
      </section>
    </>}
  </main>;
}
