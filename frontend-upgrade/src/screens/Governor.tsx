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
  isScheduledMission,
  isScheduleParseResult,
  isSchedulerMissionId,
  isSchedulerTarget,
  parseBudgetConfig,
  parseRunnerRetryPlanResult,
  parseScheduledMissionList,
  SCHEDULER_MISSION_CAP,
  SCHEDULER_NAME_MAX,
  SCHEDULER_PROMPT_MAX,
  SCHEDULER_TARGET_MAX,
} from '../governorEvals';
import type {
  AgentBreaker,
  BudgetCheckResult,
  BudgetConfig,
  CliStatus,
  ReflectionEntry,
  RunnerRetryPlanResult,
  ScheduledMission,
  ScheduleParseResult,
} from '../governorEvals';
import { EmptyState, LoadingSkeleton } from '../UiStates';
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

  const [retryPlan, setRetryPlan] = useState<RunnerRetryPlanResult | null>(null);
  const [retryPlanError, setRetryPlanError] = useState('');
  const [retryPlanLoading, setRetryPlanLoading] = useState(false);
  const [retryPrompt, setRetryPrompt] = useState('');
  const [retryDomain, setRetryDomain] = useState('');
  const [retryAgentId, setRetryAgentId] = useState('');
  const [retryAttempt, setRetryAttempt] = useState('1');
  const [retryMaxAttempts, setRetryMaxAttempts] = useState('3');
  const [retryLastError, setRetryLastError] = useState('');
  const [retryRepoCwd, setRetryRepoCwd] = useState('');
  const [retryIncludeDiagnostics, setRetryIncludeDiagnostics] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);

  const [dueMissions, setDueMissions] = useState<ScheduledMission[]>([]);
  const [dueMissionsLoading, setDueMissionsLoading] = useState(false);
  const [dueMissionsError, setDueMissionsError] = useState('');

  const [routineMissions, setRoutineMissions] = useState<ScheduledMission[]>([]);
  const [routineLoading, setRoutineLoading] = useState(false);
  const [routineError, setRoutineError] = useState('');
  const [routineForm, setRoutineForm] = useState({
    id: '',
    name: '',
    prompt: '',
    expression: '',
    target: 'notification',
  });
  const [routineFormError, setRoutineFormError] = useState('');
  const [routineParseResult, setRoutineParseResult] = useState<ScheduleParseResult | null>(null);
  const [routineParseLoading, setRoutineParseLoading] = useState(false);
  const [routineParseError, setRoutineParseError] = useState('');
  const parseTimerRef = useRef<number | null>(null);

  const breakersGate = useRef(createRequestGate());
  const clisGate = useRef(createRequestGate());
  const budgetGate = useRef(createRequestGate());
  const budgetCheckGate = useRef(createRequestGate());
  const reflectionsGate = useRef(createRequestGate());
  const retryPlanGate = useRef(createRequestGate());
  const dueMissionsGate = useRef(createRequestGate());
  const routineGate = useRef(createRequestGate());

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
      retryPlanGate.current.invalidate();
      dueMissionsGate.current.invalidate();
      routineGate.current.invalidate();
      if (parseTimerRef.current !== null) {
        clearTimeout(parseTimerRef.current);
        parseTimerRef.current = null;
      }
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
        loadDueMissions(),
        loadRoutines(),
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

  async function runRetryPlan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!available || retryPlanLoading) return;
    const token = retryPlanGate.current.next();
    setRetryPlanLoading(true);
    setRetryPlanError('');
    setRetryPlan(null);
    try {
      const res = await invoke<unknown>('runner_retry_plan', {
        prompt: retryPrompt.trim(),
        domain: retryDomain.trim() || null,
        agent_id: retryAgentId.trim(),
        attempt: Math.max(0, Math.trunc(Number(retryAttempt) || 0)),
        max_attempts: Math.max(1, Math.trunc(Number(retryMaxAttempts) || 3)),
        used_turns: Math.max(0, Math.trunc(Number(usedTurns) || 0)),
        used_minutes: Math.max(0, Number(usedMinutes) || 0),
        used_cost_usd: Math.max(0, Number(usedCost) || 0),
        last_error: retryLastError.trim() || null,
        repo_cwd: retryRepoCwd.trim() || null,
        include_diagnostics: retryIncludeDiagnostics,
      });
      if (!retryPlanGate.current.isCurrent(token)) return;
      setRetryPlan(parseRunnerRetryPlanResult(res));
    } catch (reason) {
      if (!retryPlanGate.current.isCurrent(token)) return;
      setRetryPlanError(String(reason));
    } finally {
      if (retryPlanGate.current.isCurrent(token)) setRetryPlanLoading(false);
    }
  }

  async function loadDueMissions() {
    if (!available) return;
    const token = dueMissionsGate.current.next();
    setDueMissionsLoading(true);
    setDueMissionsError('');
    try {
      const res = await invoke<unknown>('scheduler_due_missions', {
        now_ms: Date.now(),
        advance: false,
      });
      if (!dueMissionsGate.current.isCurrent(token)) return;
      setDueMissions(parseScheduledMissionList(res));
    } catch (reason) {
      if (!dueMissionsGate.current.isCurrent(token)) return;
      setDueMissionsError(String(reason));
    } finally {
      if (dueMissionsGate.current.isCurrent(token)) setDueMissionsLoading(false);
    }
  }

  async function loadRoutines() {
    if (!available) return;
    const token = routineGate.current.next();
    setRoutineLoading(true);
    setRoutineError('');
    try {
      const res = await invoke<unknown>('scheduler_list');
      if (!routineGate.current.isCurrent(token)) return;
      setRoutineMissions(parseScheduledMissionList(res));
    } catch (reason) {
      if (!routineGate.current.isCurrent(token)) return;
      setRoutineError(String(reason));
    } finally {
      if (routineGate.current.isCurrent(token)) setRoutineLoading(false);
    }
  }

  function debouncedParseExpression(expression: string) {
    if (parseTimerRef.current !== null) clearTimeout(parseTimerRef.current);
    setRoutineParseError('');
    if (!expression.trim()) {
      setRoutineParseResult(null);
      return;
    }
    parseTimerRef.current = window.setTimeout(async () => {
      parseTimerRef.current = null;
      setRoutineParseLoading(true);
      try {
        const res = await invoke<unknown>('scheduler_parse', { expression: expression.trim() });
        if (!isScheduleParseResult(res)) throw new Error('Malformed schedule parse response.');
        setRoutineParseResult(res);
      } catch (reason) {
        setRoutineParseError(String(reason));
        setRoutineParseResult(null);
      } finally {
        setRoutineParseLoading(false);
      }
    }, 300);
  }

  function validateRoutineForm(f: { id: string; name: string; prompt: string; target: string }): { ok: true } | { ok: false; error: string } {
    if (!f.id.trim()) return { ok: false, error: 'Id is required.' };
    if (!isSchedulerMissionId(f.id.trim())) return { ok: false, error: 'Id must match [A-Za-z0-9_-] and be at most 64 chars.' };
    if (!f.name.trim()) return { ok: false, error: 'Name is required.' };
    if (f.name.trim().length > SCHEDULER_NAME_MAX) return { ok: false, error: `Name must be at most ${SCHEDULER_NAME_MAX} chars.` };
    if (!f.prompt.trim()) return { ok: false, error: 'Prompt is required.' };
    if (f.prompt.trim().length > SCHEDULER_PROMPT_MAX) return { ok: false, error: `Prompt must be at most ${SCHEDULER_PROMPT_MAX} chars.` };
    if (!f.target.trim()) return { ok: false, error: 'Target is required.' };
    if (!isSchedulerTarget(f.target.trim())) return { ok: false, error: `Target must be notification, relay:<room>, or job_queue (max ${SCHEDULER_TARGET_MAX} chars).` };
    return { ok: true };
  }

  async function saveRoutine(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!available || routineLoading) return;
    setRoutineError('');
    const validation = validateRoutineForm(routineForm);
    if (!validation.ok) {
      setRoutineFormError(validation.error);
      return;
    }
    setRoutineFormError('');
    const token = routineGate.current.next();
    setRoutineLoading(true);
    try {
      const res = await invoke<unknown>('scheduler_upsert', {
        id: routineForm.id.trim(),
        name: routineForm.name.trim(),
        prompt: routineForm.prompt.trim(),
        expression: routineForm.expression.trim(),
        target: routineForm.target.trim(),
      });
      if (!routineGate.current.isCurrent(token)) return;
      if (!isScheduledMission(res)) throw new Error('Malformed scheduler upsert response.');
      await loadRoutines();
      setRoutineForm({ id: '', name: '', prompt: '', expression: '', target: 'notification' });
      setRoutineParseResult(null);
    } catch (reason) {
      if (!routineGate.current.isCurrent(token)) return;
      setRoutineError(String(reason));
    } finally {
      if (routineGate.current.isCurrent(token)) setRoutineLoading(false);
    }
  }

  async function toggleRoutine(id: string, paused: boolean) {
    if (!available || routineLoading) return;
    setRoutineError('');
    const token = routineGate.current.next();
    setRoutineLoading(true);
    try {
      const res = await invoke<unknown>('scheduler_toggle', { id, paused });
      if (!routineGate.current.isCurrent(token)) return;
      if (!isScheduledMission(res)) throw new Error('Malformed scheduler toggle response.');
      await loadRoutines();
    } catch (reason) {
      if (!routineGate.current.isCurrent(token)) return;
      setRoutineError(String(reason));
    } finally {
      if (routineGate.current.isCurrent(token)) setRoutineLoading(false);
    }
  }

  function editRoutine(mission: ScheduledMission) {
    setRoutineForm({
      id: mission.id,
      name: mission.name,
      prompt: mission.prompt,
      expression: typeof mission.schedule.expression === 'string' ? mission.schedule.expression : '',
      target: mission.target,
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  const turnsPct = budget.maxTurns > 0
    ? Math.min(100, Math.round(((Number(usedTurns) || 0) / budget.maxTurns) * 100))
    : 0;

  const routineListCapReached = routineMissions.length >= SCHEDULER_MISSION_CAP;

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
        {breakersLoading && !breakers.length ? <LoadingSkeleton label="Loading circuit breakers…" count={3} variant="card" />
          : breakers.length === 0 ? <EmptyState
            title="No breaker state recorded yet"
            description="Breakers trip automatically when an agent hits consecutive failures."
          />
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
        {cliLoading && !clis.length ? <LoadingSkeleton label="Checking local CLIs…" count={4} variant="card" />
          : clis.length === 0 ? <EmptyState title="No local CLI status reported" />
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
          ? <LoadingSkeleton className="ui-skeleton-group--spaced" label="Loading reflections…" count={2} variant="row" />
          : reflections.length === 0
            ? <EmptyState className="ui-empty-state--spaced" title="No reflections match this filter yet." />
            : <ul className="kova-ops-list">{reflections.map(r => <li key={r.id}>
                <div className="kova-ops-card-head">
                  <strong>{r.domain} · {r.taskId}</strong>
                  <span className="kova-ops-meta">{r.agentId} · {r.outcome} · {formatEpochMs(r.createdAt)}</span>
                </div>
                <p>{r.lesson}</p>
              </li>)}</ul>}
          </section>

          {/* Retry planner section */}
          <section className="kova-ops-panel" aria-labelledby="gov-retry-heading">
            <div className="kova-ops-head">
              <h2 id="gov-retry-heading">Retry planner</h2>
              <span className="kova-ops-meta">Compute a retry plan from governor state</span>
            </div>
            {retryPlanLoading && <div className="ops-alert" role="alert">Computing retry plan…</div>}
            {retryPlanError && <div className="ops-alert" role="alert">{retryPlanError}</div>}
            <form onSubmit={e => runRetryPlan(e)} className="kova-ops-form">
              <div className="kova-ops-row">
                <div className="kova-ops-field">
                  <label htmlFor="retry-prompt">Prompt</label>
                  <textarea id="retry-prompt" rows={4} value={retryPrompt} onChange={e => setRetryPrompt(e.target.value)} placeholder="Run the previous prompt again, with updated context or domain constraints." required />
                </div>
                <div className="kova-ops-field">
                  <label htmlFor="retry-domain">Domain</label>
                  <input id="retry-domain" value={retryDomain} onChange={e => setRetryDomain(e.target.value)} placeholder="e.g. rust-backend" />
                </div>
              </div>
              <div className="kova-ops-row">
                <div className="kova-ops-field">
                  <label htmlFor="retry-agent-id">Agent ID</label>
                  <input id="retry-agent-id" value={retryAgentId} onChange={e => setRetryAgentId(e.target.value)} placeholder="kova-lead" />
                </div>
                <div className="kova-ops-field">
                  <label htmlFor="retry-attempt">Attempt</label>
                  <input id="retry-attempt" type="number" min="1" value={retryAttempt} onChange={e => setRetryAttempt(e.target.value)} />
                </div>
                <div className="kova-ops-field">
                  <label htmlFor="retry-max-attempts">Max attempts</label>
                  <input id="retry-max-attempts" type="number" min="1" value={retryMaxAttempts} onChange={e => setRetryMaxAttempts(e.target.value)} />
                </div>
              </div>
              <div className="kova-ops-row">
                <div className="kova-ops-field">
                  <label htmlFor="retry-last-error">Last error (optional)</label>
                  <textarea id="retry-last-error" rows={3} value={retryLastError} onChange={e => setRetryLastError(e.target.value)} placeholder="Optional: last error text for diagnostics" />
                </div>
                <div className="kova-ops-field">
                  <label htmlFor="retry-repo-cwd">Repo CWD (optional)</label>
                  <input id="retry-repo-cwd" value={retryRepoCwd} onChange={e => setRetryRepoCwd(e.target.value)} placeholder="/path/to/repo" />
                </div>
                <div className="kova-ops-field">
                  <label>
                    <input type="checkbox" checked={retryIncludeDiagnostics} onChange={e => setRetryIncludeDiagnostics(e.target.checked)} />
                    Include diagnostics (runs in-process, zero subprocesses)
                  </label>
                </div>
              </div>
              <div className="kova-ops-row">
                <button type="submit" className="kova-ops-primary" disabled={retryPlanLoading}>
                  <Icon name="activity" size={14} />
                  {retryPlanLoading ? 'Computing…' : 'Run retry plan'}
                </button>
              </div>
            </form>
            {retryPlan && !retryPlanLoading && (
              <div className="kova-ops-accordion" aria-expanded={handoffOpen} onClick={() => setHandoffOpen(prev => !prev)}>
                <div className="kova-ops-accordion-head">
                  <strong>Retry Handoff Packet</strong>
                  <Icon name="chevron-down" size={14} />
                </div>
                {handoffOpen && (
                  <div className="kova-ops-accordion-body">
                    {retryPlan.handoffPacket && (
                      <div className="kova-ops-card">
                        <div className="kova-ops-card-head">
                          <strong>Attempt</strong> {retryPlan.handoffPacket.attempt} / {retryPlan.handoffPacket.maxAttempts}
                        </div>
                        <div className="kova-ops-card-body">
                          <strong>Recommended model:</strong> {retryPlan.handoffPacket.recommendedModel ?? 'none'}
                        </div>
                        <div className="kova-ops-card-body">
                          <strong>Reflection lessons:</strong>
                          <ul>
                            {retryPlan.handoffPacket.reflectionLessons.map((lesson, i) => (
                              <li key={i}>{lesson}</li>
                            ))}
                          </ul>
                        </div>
                        <div className="kova-ops-card-body">
                          <strong>Diagnostics:</strong> {retryPlan.handoffPacket.diagnostics}
                        </div>
                        <div className="kova-ops-card-body">
                          <strong>Summary:</strong> {retryPlan.handoffPacket.summary}
                        </div>
                        <button type="button" className="kova-ops-btn--small" onClick={() => navigator.clipboard.writeText(retryPlan.handoffPacket?.summary ?? '')}>Copy summary</button>
                      </div>
                    )}
                    {retryPlan.route && (
                      <div className="kova-ops-card">
                        <div className="kova-ops-card-head">
                          <strong>Route decision</strong>
                        </div>
                        <div className="kova-ops-card-body">
                          <pre className="kova-ops-code">{JSON.stringify(retryPlan.route, null, 2)}</pre>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Due missions section */}
          <section className="kova-ops-panel" aria-labelledby="gov-due-missions-heading">
            <div className="kova-ops-head">
              <h2 id="gov-due-missions-heading">Due missions</h2>
              <span className="kova-ops-meta">{dueMissions.length} mission{(dueMissions.length !== 1 ? 's' : '')}</span>
            </div>
            {dueMissionsLoading && <div className="ops-alert" role="alert">Loading due missions…</div>}
            {dueMissionsError && <div className="ops-alert" role="alert">{dueMissionsError}</div>}
            {dueMissions.length === 0
              ? <EmptyState className="ui-empty-state--spaced" title="No due missions" />
              : <ul className="kova-ops-list">
                {dueMissions.map((m) => (
                  <li key={m.id} className="kova-ops-card">
                    <div className="kova-ops-card-head">
                      <strong>{m.name}</strong>
                      <span className="kova-ops-badge" data-state={m.paused ? 'open' : 'available'}>{m.paused ? 'Paused' : 'Active'}</span>
                    </div>
                    <div className="kova-ops-card-body">
                      <span className="kova-ops-meta">Next run: {formatEpochMs(m.nextRunMs)}</span>
                      <span className="kova-ops-meta">Target: {m.target}</span>
                    </div>
                  </li>
                ))}
              </ul>}
            <button type="button" className="kova-ops-btn--small" onClick={() => void loadDueMissions()}>Refresh</button>
          </section>

          {/* Routine scheduler section */}
          <section className="kova-ops-panel" aria-labelledby="gov-routine-scheduler-heading">
            <div className="kova-ops-head">
              <h2 id="gov-routine-scheduler-heading">Routine scheduler</h2>
              <span className="kova-ops-meta">Natural-language scheduled missions</span>
            </div>
            {routineLoading && <div className="ops-alert" role="alert">Loading routines…</div>}
            {routineError && <div className="ops-alert" role="alert">{routineError}</div>}
            {routineListCapReached && <p className="kova-ops-meta">Mission list cap reached ({SCHEDULER_MISSION_CAP} missions). Delete an existing routine before creating more.</p>}

            <form onSubmit={e => saveRoutine(e)} className="kova-ops-form">
              <div className="kova-ops-fields">
                <div className="kova-ops-field">
                  <label htmlFor="rs-id">Id</label>
                  <input id="rs-id" value={routineForm.id} onChange={e => setRoutineForm({ ...routineForm, id: e.target.value })} placeholder="weekly-eval" />
                  {routineFormError && <p className="kova-ops-meta">{routineFormError}</p>}
                </div>
                <div className="kova-ops-field">
                  <label htmlFor="rs-name">Name</label>
                  <input id="rs-name" value={routineForm.name} onChange={e => setRoutineForm({ ...routineForm, name: e.target.value })} placeholder="Weekly eval sweep" />
                </div>
              </div>
              <div className="kova-ops-field">
                <label htmlFor="rs-prompt">Prompt</label>
                <textarea id="rs-prompt" rows={3} value={routineForm.prompt} onChange={e => {
                  setRoutineForm({ ...routineForm, prompt: e.target.value });
                  debouncedParseExpression(routineForm.expression);
                }} placeholder="Run weekly evals and post summary to relay" />
              </div>
              <div className="kova-ops-row">
                <div className="kova-ops-field">
                  <label htmlFor="rs-expression">Schedule expression</label>
                  <input id="rs-expression" value={routineForm.expression} onChange={e => {
                    setRoutineForm({ ...routineForm, expression: e.target.value });
                    debouncedParseExpression(e.target.value);
                  }} placeholder="every 15m, daily at 09:00, weekdays at 08:30" />
                </div>
                <div className="kova-ops-field">
                  <label htmlFor="rs-target">Target</label>
                  <select id="rs-target" value={routineForm.target} onChange={e => setRoutineForm({ ...routineForm, target: e.target.value })}>
                    <option value="notification">notification</option>
                    <option value="job_queue">job_queue</option>
                  </select>
                </div>
              </div>
              <div className="kova-ops-row">
                <button type="submit" className="kova-ops-primary" disabled={routineLoading}>
                  <Icon name="plus" size={14} />
                  {routineLoading ? 'Saving…' : 'Create routine'}
                </button>
                <button type="button" className="kova-ops-btn--small" onClick={() => setRoutineForm({ id: '', name: '', prompt: '', expression: '', target: 'notification' })}>Clear</button>
              </div>
            </form>

            {routineParseLoading && <div className="ops-alert" role="alert">Parsing schedule…</div>}
            {routineParseError && <div className="ops-alert" role="alert">{routineParseError}</div>}
            {routineParseResult && (
              <div className="kova-ops-card">
                <div className="kova-ops-card-head">
                  <strong>Live preview</strong>
                </div>
                <div className="kova-ops-card-body">
                  <span className="kova-ops-meta">Kind:</span> {routineParseResult.kind}
                </div>
                <div className="kova-ops-card-body">
                  <span className="kova-ops-meta">Summary:</span> {routineParseResult.summary}
                </div>
                {routineParseResult.intervalSecs != null && (
                  <div className="kova-ops-card-body">
                    <span className="kova-ops-meta">Interval:</span> {routineParseResult.intervalSecs}s
                  </div>
                )}
                {routineParseResult.hour != null && routineParseResult.minute != null && (
                  <div className="kova-ops-card-body">
                    <span className="kova-ops-meta">Time:</span> {routineParseResult.hour.toString().padStart(2, '0')}:{routineParseResult.minute.toString().padStart(2, '0')} UTC
                  </div>
                )}
                {routineParseResult.weekday != null && (
                  <div className="kova-ops-card-body">
                    <span className="kova-ops-meta">Weekday:</span> {['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][routineParseResult.weekday]}
                  </div>
                )}
              </div>
            )}

            <div className="kova-ops-head">
              <h2 style={{ margin: 0, fontSize: '16px' }}>Saved routines</h2>
              <span className="kova-ops-meta">{routineMissions.length} routine{(routineMissions.length !== 1 ? 's' : '')}</span>
            </div>
            {routineMissions.length === 0
              ? <EmptyState className="ui-empty-state--spaced" title="No routines yet" />
              : <ul className="kova-ops-list">
                {routineMissions.map((m) => (
                  <li key={m.id} className="kova-ops-card">
                    <div className="kova-ops-card-head">
                      <strong>{m.name}</strong>
                      <span className="kova-ops-badge" data-state={m.paused ? 'open' : 'available'}>{m.paused ? 'Paused' : 'Active'}</span>
                    </div>
                    <div className="kova-ops-card-body">
                      <span className="kova-ops-meta">Schedule: {typeof m.schedule.expression === 'string' ? m.schedule.expression : 'custom'}</span>
                      <span className="kova-ops-meta">Next run: {formatEpochMs(m.nextRunMs)}</span>
                      <span className="kova-ops-meta">Target: {m.target}</span>
                    </div>
                    <div className="kova-ops-row">
                      <button type="button" className="kova-ops-btn--small" onClick={() => editRoutine(m)}>Edit</button>
                      <button type="button" className="kova-ops-btn--small" onClick={() => toggleRoutine(m.id, !m.paused)} disabled={routineLoading}>
                        {m.paused ? 'Resume' : 'Pause'}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>}
            <button type="button" className="kova-ops-btn--small" onClick={() => void loadRoutines()} disabled={routineLoading}>Refresh</button>
          </section>

        </>}
      </main>;
}
