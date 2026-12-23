import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import {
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
import './diagnostics.css';
import './ops.css';

export default function Governor() {
  const available = isTauri();
  const [breakers, setBreakers] = useState<AgentBreaker[]>([]);
  const [breakersLoading, setBreakersLoading] = useState(false);
  const [breakersError, setBreakersError] = useState('');
  const [resettingAgent, setResettingAgent] = useState<string | null>(null);

  const [clis, setClis] = useState<CliStatus[]>([]);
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

  const loadAll = useCallback(async () => {
    if (!available) return;
    setBreakersLoading(true);
    setBreakersError('');
    setCliError('');
    setBudgetError('');
    setReflectionsError('');

    const [breakerRes, cliRes, budgetRes, reflRes] = await Promise.allSettled([
      invoke<unknown>('harness_breaker_status'),
      invoke<unknown>('harness_cli_status'),
      invoke<unknown>('harness_budget_read'),
      invoke<unknown>('harness_reflection_search', {
        query: searchQuery.trim() || null,
        domain: searchDomain.trim() || null,
        limit: 25,
      }),
    ]);

    if (breakerRes.status === 'fulfilled') {
      setBreakers(Array.isArray(breakerRes.value) ? breakerRes.value.filter(isAgentBreaker) : []);
    } else {
      setBreakersError(String(breakerRes.reason));
    }

    if (cliRes.status === 'fulfilled') {
      setClis(Array.isArray(cliRes.value) ? cliRes.value.filter(isCliStatus) : []);
    } else {
      setCliError(String(cliRes.reason));
    }

    if (budgetRes.status === 'fulfilled') {
      setBudget(parseBudgetConfig(budgetRes.value));
    } else {
      setBudgetError(String(budgetRes.reason));
    }

    if (reflRes.status === 'fulfilled') {
      setReflections(Array.isArray(reflRes.value) ? reflRes.value.filter(isReflectionEntry) : []);
    } else {
      setReflectionsError(String(reflRes.reason));
    }

    setBreakersLoading(false);
  }, [available, searchQuery, searchDomain]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function resetBreaker(id: string) {
    if (!available || resettingAgent) return;
    setResettingAgent(id);
    setBreakersError('');
    try {
      await invoke('harness_breaker_reset', { agentId: id });
      await loadAll();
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
      await invoke('harness_budget_write', { payload });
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
    setCheckingBudget(true);
    setBudgetError('');
    try {
      const res = await invoke<unknown>('harness_budget_check', {
        usedTurns: Math.max(0, Math.trunc(Number(usedTurns) || 0)),
        usedMinutes: Math.max(0, Number(usedMinutes) || 0),
        usedCostUsd: Math.max(0, Number(usedCost) || 0),
      });
      if (!isBudgetCheckResult(res)) throw new Error('Malformed budget check response.');
      setBudgetCheck(res);
    } catch (reason) {
      setBudgetError(String(reason));
    } finally {
      setCheckingBudget(false);
    }
  }

  async function searchReflections(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!available) return;
    setReflectionsError('');
    try {
      const res = await invoke<unknown>('harness_reflection_search', {
        query: searchQuery.trim() || null,
        domain: searchDomain.trim() || null,
        limit: 25,
      });
      setReflections(Array.isArray(res) ? res.filter(isReflectionEntry) : []);
    } catch (reason) {
      setReflectionsError(String(reason));
    }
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
      await loadAll();
    } catch (reason) {
      setReflectionsError(String(reason));
    } finally {
      setAddingReflection(false);
    }
  }

  const turnsPct = budget.maxTurns > 0
    ? Math.min(100, Math.round(((Number(usedTurns) || 0) / budget.maxTurns) * 100))
    : 0;

  return <main className="kova-diagnostics kova-ops">
    <header>
      <div>
        <h1>Governor &amp; CLI readiness</h1>
        <p>Circuit breakers, budget preflight limits, Harness² reflections, and local CLI availability.</p>
      </div>
      <button type="button" disabled={!available || breakersLoading} onClick={() => void loadAll()}>
        {breakersLoading ? 'Refreshing…' : 'Refresh'}
      </button>
    </header>

    {!available ? <p role="status">Open the Tauri desktop app to inspect live harness breakers, budgets, and local CLIs.</p> : <>
      <section className="kova-ops-panel" aria-labelledby="gov-breakers-heading">
        <div className="kova-ops-head">
          <h2 id="gov-breakers-heading">Agent circuit breakers</h2>
          <span className="kova-ops-meta">{breakers.length} tracked</span>
        </div>
        {breakersError && <p role="alert">{breakersError}</p>}
        {breakersLoading && !breakers.length ? <p role="status">Loading circuit breakers…</p>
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
            <button type="button" disabled={resettingAgent === b.agentId} onClick={() => void resetBreaker(b.agentId)}>
              {resettingAgent === b.agentId ? 'Resetting…' : 'Reset breaker'}
            </button>
          </article>)}</div>}
      </section>

      <section className="kova-ops-panel" aria-labelledby="gov-cli-heading">
        <div className="kova-ops-head">
          <h2 id="gov-cli-heading">Local CLI readiness</h2>
          <span className="kova-ops-meta">{clis.filter(c => c.available).length}/{clis.length} available</span>
        </div>
        {cliError && <p role="alert">{cliError}</p>}
        {clis.length === 0 && !cliError ? <p role="status">Checking local CLIs…</p>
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
        </div>
        {budgetError && <p role="alert">{budgetError}</p>}
        {budgetMessage && <p role="status">{budgetMessage}</p>}
        <form className="kova-ops-form" onSubmit={saveBudget}>
          <div className="kova-ops-fields">
            <div className="kova-ops-field">
              <label htmlFor="budget-turns">Max turns</label>
              <input id="budget-turns" type="number" min={1} value={budget.maxTurns}
                onChange={e => setBudget(b => ({ ...b, maxTurns: Number(e.target.value) }))} />
            </div>
            <div className="kova-ops-field">
              <label htmlFor="budget-minutes">Max minutes</label>
              <input id="budget-minutes" type="number" min={1} step="0.5" value={budget.maxMinutes}
                onChange={e => setBudget(b => ({ ...b, maxMinutes: Number(e.target.value) }))} />
            </div>
            <div className="kova-ops-field">
              <label htmlFor="budget-cost">Max cost (USD)</label>
              <input id="budget-cost" type="number" min={0.1} step="0.1" value={budget.maxCostUsd}
                onChange={e => setBudget(b => ({ ...b, maxCostUsd: Number(e.target.value) }))} />
            </div>
          </div>
          <div className="kova-ops-row">
            <button type="submit" className="kova-ops-primary" disabled={savingBudget}>
              {savingBudget ? 'Saving…' : 'Save limits'}
            </button>
          </div>
        </form>

        <form className="kova-ops-form" onSubmit={runBudgetCheck} style={{ marginTop: 16 }}>
          <div className="kova-ops-fields">
            <div className="kova-ops-field">
              <label htmlFor="check-turns">Simulated turns used</label>
              <input id="check-turns" type="number" min={0} value={usedTurns} onChange={e => setUsedTurns(e.target.value)} />
            </div>
            <div className="kova-ops-field">
              <label htmlFor="check-minutes">Simulated minutes used</label>
              <input id="check-minutes" type="number" min={0} step="0.5" value={usedMinutes} onChange={e => setUsedMinutes(e.target.value)} />
            </div>
            <div className="kova-ops-field">
              <label htmlFor="check-cost">Simulated cost (USD)</label>
              <input id="check-cost" type="number" min={0} step="0.1" value={usedCost} onChange={e => setUsedCost(e.target.value)} />
            </div>
          </div>
          <div className="kova-ops-meter" role="progressbar" aria-label="Turn usage" aria-valuenow={turnsPct} aria-valuemin={0} aria-valuemax={100}>
            <span style={{ width: `${turnsPct}%` }} />
          </div>
          <div className="kova-ops-row">
            <button type="submit" disabled={checkingBudget}>
              {checkingBudget ? 'Checking…' : 'Check preflight'}
            </button>
            {budgetCheck && <>
              <span className="kova-ops-badge" data-state={budgetCheck.status}>{budgetCheck.status}</span>
              <span className="kova-ops-meta">{budgetCheck.reason}</span>
            </>}
          </div>
        </form>
      </section>

      <section className="kova-ops-panel" aria-labelledby="gov-reflections-heading">
        <div className="kova-ops-head">
          <h2 id="gov-reflections-heading">Harness² reflections</h2>
          <span className="kova-ops-meta">{reflections.length} shown</span>
        </div>
        {reflectionsError && <p role="alert">{reflectionsError}</p>}
        {reflectionNotice && <p role="status">{reflectionNotice}</p>}
        <form className="kova-ops-row" onSubmit={searchReflections}>
          <input aria-label="Search reflections" placeholder="Search lessons…" value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)} style={{ flex: '1 1 200px' }} />
          <input aria-label="Filter by domain" placeholder="Domain (e.g. rust)" value={searchDomain}
            onChange={e => setSearchDomain(e.target.value)} style={{ flex: '0 1 180px' }} />
          <button type="submit">Search</button>
        </form>

        <form className="kova-ops-form" onSubmit={addReflection} style={{ marginTop: 14 }}>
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
              {addingReflection ? 'Saving…' : 'Add reflection'}
            </button>
          </div>
        </form>

        {reflections.length === 0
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
