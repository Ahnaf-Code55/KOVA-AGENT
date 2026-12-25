import { useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { formatUsdCost } from '../formatUsdCost';
import {
  DIAGNOSTICS_BUCKET_LIMIT,
  DIAGNOSTICS_HARNESS_LIMIT,
  DIAGNOSTICS_ROW_LIMIT,
  capList,
  detailPreview,
} from '../stressLimits';
import './diagnostics.css';
import './ops.css';
import './ops-v1.css';
import { Icon } from './work-icons';
import OpsPreviewGrid from './OpsPreviewGrid';

type UsageBucket = { key: string; turns: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; costUsd: number };
type UsageSummary = {
  turns: number; totalTokens: number; cacheHitPct: number; totalCostUsd: number;
  estimatedCacheSavingsUsd?: number;
  byAgent: UsageBucket[]; byModel: UsageBucket[];
};
type UsageRecord = { id: string; agentId: string; model: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; costUsd: number; createdAt: number };
type IngestReport = { inserted: number; skippedDuplicates: number };
type AuditEntry = { id: string; timestampMs: number; category: string; action: string; actor: string; detail: unknown };
type AuditStats = { totalEvents: number; byCategory: Record<string, number> };
type Lease = { taskId: string; agentId: string; patterns: string[]; claimedAt: number };
type Handoff = { taskId: string; fromAgent: string; toAgent: string; goal: string; verifyStatus: string; nextStep: string; createdAt: number };
type Breaker = { agentId: string; state: string; consecutiveFailures: number };
type Tab = 'Usage' | 'Audit' | 'Harness';
type UsageDiagnosticsData = {
  tab: 'Usage';
  summary: UsageSummary;
  records: UsageRecord[];
  totalRecords: number;
  totalAgents: number;
  totalModels: number;
};
type AuditDiagnosticsData = { tab: 'Audit'; stats: AuditStats; entries: AuditEntry[]; totalEntries: number };
type HarnessDiagnosticsData = {
  tab: 'Harness';
  leases: Lease[];
  totalLeases: number;
  handoffs: Handoff[];
  totalHandoffs: number;
  breakers: Breaker[];
  totalBreakers: number;
};
type Data = UsageDiagnosticsData | AuditDiagnosticsData | HarnessDiagnosticsData;

const tabs: Tab[] = ['Usage', 'Audit', 'Harness'];
const number = new Intl.NumberFormat();
const date = (ms: number) => new Date(ms).toLocaleString();

async function loadDiagnostics(tab: Tab, workspaceId: string, category: string): Promise<Data> {
  if (tab === 'Usage') {
    const [summary, records] = await Promise.all([
      invoke<UsageSummary>('usage_summary', { workspaceId }),
      invoke<unknown>('usage_list', { workspaceId, limit: DIAGNOSTICS_ROW_LIMIT }),
    ]);
    if (
      !summary ||
      typeof summary !== 'object' ||
      !Array.isArray(summary.byAgent) ||
      !Array.isArray(summary.byModel) ||
      !Array.isArray(records)
    ) {
      throw new Error('The backend returned malformed usage diagnostics.');
    }
    const boundedRecords = capList(records, DIAGNOSTICS_ROW_LIMIT);
    const byAgent = capList(summary.byAgent, DIAGNOSTICS_BUCKET_LIMIT);
    const byModel = capList(summary.byModel, DIAGNOSTICS_BUCKET_LIMIT);
    return {
      tab,
      summary: { ...summary, byAgent: byAgent.items, byModel: byModel.items },
      records: boundedRecords.items,
      totalRecords: boundedRecords.total,
      totalAgents: byAgent.total,
      totalModels: byModel.total,
    };
  }
  if (tab === 'Audit') {
    const [stats, entries] = await Promise.all([
      invoke<AuditStats>('audit_stats'),
      invoke<unknown>('audit_list', { limit: DIAGNOSTICS_ROW_LIMIT, category: category || null }),
    ]);
    if (!stats || typeof stats !== 'object' || !Array.isArray(entries)) {
      throw new Error('The backend returned malformed audit diagnostics.');
    }
    const boundedEntries = capList(entries, DIAGNOSTICS_ROW_LIMIT);
    return { tab, stats, entries: boundedEntries.items, totalEntries: boundedEntries.total };
  }
  const [leases, handoffs, breakers] = await Promise.all([
    invoke<unknown>('harness_lease_list'),
    invoke<unknown>('harness_handoff_list'),
    invoke<unknown>('harness_breaker_status'),
  ]);
  if (!Array.isArray(leases) || !Array.isArray(handoffs) || !Array.isArray(breakers)) {
    throw new Error('The backend returned malformed harness diagnostics.');
  }
  const boundedLeases = capList(leases, DIAGNOSTICS_HARNESS_LIMIT);
  const boundedHandoffs = capList(handoffs, DIAGNOSTICS_HARNESS_LIMIT);
  const boundedBreakers = capList(breakers, DIAGNOSTICS_HARNESS_LIMIT);
  return {
    tab,
    leases: boundedLeases.items,
    totalLeases: boundedLeases.total,
    handoffs: boundedHandoffs.items,
    totalHandoffs: boundedHandoffs.total,
    breakers: boundedBreakers.items,
    totalBreakers: boundedBreakers.total,
  };
}

function Breakdown({ title, rows, total }: { title: string; rows: UsageBucket[]; total?: number }) {
  const maxTokens = rows.reduce((max, row) => Math.max(max, row.inputTokens + row.outputTokens + row.cacheReadTokens), 1);
  const totalRows = total ?? rows.length;
  return <section><h3>{title}</h3>{rows.length ? <><div className="settings-table" tabIndex={0} role="region" aria-label={title}><table><thead><tr><th>Name</th><th>Turns</th><th>Tokens</th><th>Cost</th></tr></thead>
    <tbody>{rows.map(row => <tr key={row.key}><td>{row.key}</td><td>{number.format(row.turns)}</td>
      <td>{number.format(row.inputTokens + row.outputTokens + row.cacheReadTokens)} <meter min={0} max={maxTokens} value={row.inputTokens + row.outputTokens + row.cacheReadTokens} aria-label={`${row.key} relative token usage`} /></td><td>{formatUsdCost(row.costUsd)}</td></tr>)}</tbody>
  </table></div>{totalRows > rows.length && <p className="settings-truncation" role="status">Showing the top {rows.length} of {totalRows} {title.toLowerCase()} groups.</p>}</> : <p className="settings-state">No usage recorded.</p>}</section>;
}

function AuditDetail({ detail }: { detail: unknown }) {
  const preview = detailPreview(detail, 4000);
  return <details><summary>Details{preview.truncated ? ' (truncated)' : ''}</summary><pre>{preview.text}</pre></details>;
}

export default function Diagnostics({ workspaceId }: { workspaceId: string }) {
  const [tab, setTab] = useState<Tab>('Usage');
  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [category, setCategory] = useState('');
  const [filter, setFilter] = useState('');
  const [agentId, setAgentId] = useState('');
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionStatus, setActionStatus] = useState('');
  const revokeTimers = useRef<number[]>([]);
  const available = isTauri();

  useEffect(() => () => {
    for (const timer of revokeTimers.current) window.clearTimeout(timer);
    revokeTimers.current = [];
  }, []);

  async function ingest(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!agentId.trim() || !path.trim() || busy) return;
    setBusy(true);
    setActionStatus('');
    try {
      const report = await invoke<IngestReport>('usage_ingest_jsonl', {
        workspaceId, agentId: agentId.trim(), path: path.trim(),
      });
      setActionStatus('Imported ' + report.inserted + ' records; skipped ' + report.skippedDuplicates + ' duplicates.');
      setRevision(value => value + 1);
    } catch (reason) {
      setActionStatus('Import failed: ' + String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function exportAudit() {
    if (busy) return;
    setBusy(true);
    setActionStatus('');
    try {
      const content = await invoke<string>('audit_export');
      const url = URL.createObjectURL(new Blob([content], { type: 'application/x-ndjson' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'kova-audit.jsonl';
      link.click();
      const timer = window.setTimeout(() => {
        URL.revokeObjectURL(url);
        revokeTimers.current = revokeTimers.current.filter(id => id !== timer);
      }, 1000);
      revokeTimers.current.push(timer);
      setActionStatus('Global audit export prepared.');
    } catch (reason) {
      setActionStatus('Export failed: ' + String(reason));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!available) return;
    let current = true;
    setData(null);
    setError('');
    loadDiagnostics(tab, workspaceId, filter).then(result => {
      if (current) setData(result);
    }, reason => {
      if (current) setError(String(reason));
    });
    return () => { current = false; };
  }, [available, tab, workspaceId, revision, filter]);

  return <main className="kova-diagnostics kova-ops ops-v1">
    <header>
      <div>
        <span className="ops-eyebrow">Operations · Diagnostics</span>
        <h1>Diagnostics</h1>
        <p>Inspect usage totals, audit records, and harness activity across the active workspace.</p>
      </div>
      <button type="button" className="ops-btn" disabled={!available} onClick={() => setRevision(value => value + 1)}>
        <Icon name="activity" size={15} />
        Refresh
      </button>
    </header>
    {!available ? <OpsPreviewGrid
      message="Open the Tauri desktop app to inspect usage totals, audit records, and harness activity."
      capabilities={[
        { icon: 'activity', title: 'Usage & token summary', description: 'Track turns, input/output tokens, cache hit rate, estimated savings, and spend.', command: 'usage_summary' },
        { icon: 'layers', title: 'Agent & model breakdown', description: 'Compare relative token consumption and cost grouped by agent and model.', command: 'usage_list' },
        { icon: 'list', title: 'Audit trail view', description: 'Filter recorded audit entries by category and export global JSONL logs.', command: 'audit_list' },
        { icon: 'shield', title: 'Harness diagnostics', description: 'Inspect active file leases, agent handoffs, and circuit breaker states.', command: 'harness_lease_list' },
      ]}
    /> : <>
      <nav className="ops-tabs" aria-label="Diagnostics views">{tabs.map(item => <button type="button" key={item}
        aria-pressed={tab === item} onClick={() => { setTab(item); setActionStatus(''); }}>{item}</button>)}</nav>
      {error ? <div role="alert">Could not load diagnostics. {error}{' '}
        <button type="button" onClick={() => setRevision(value => value + 1)}>Retry diagnostics</button>
      </div> : !data || data.tab !== tab ? <p className="settings-state" role="status">Loading diagnostics…</p> : <>
        {data.tab === 'Usage' && <>
          <p>Workspace <strong>{workspaceId}</strong></p>
          <div className="kova-metrics">
            <div><strong>{number.format(data.summary.turns)}</strong>Turns</div>
            <div><strong>{number.format(data.summary.totalTokens)}</strong>Tokens</div>
            <div><strong>{data.summary.cacheHitPct.toFixed(1)}%</strong>Cache hit</div>
            {data.summary.estimatedCacheSavingsUsd !== undefined && <div><strong>{formatUsdCost(data.summary.estimatedCacheSavingsUsd)}</strong>Cache savings</div>}
            <div><strong>{formatUsdCost(data.summary.totalCostUsd)}</strong>Cost</div>
          </div>
          <Breakdown title="By agent" rows={data.summary.byAgent} total={data.totalAgents} /><Breakdown title="By model" rows={data.summary.byModel} total={data.totalModels} />
          <section><h3>Recent usage</h3>{data.records.length ? <><ul>{data.records.map(record =>
            <li key={record.id}>{record.agentId} · {record.model} · {number.format(record.inputTokens + record.outputTokens + record.cacheReadTokens)} tokens · {formatUsdCost(record.costUsd)} · {date(record.createdAt)}</li>
          )}</ul>{data.totalRecords > data.records.length && <p className="settings-truncation" role="status">Showing the newest {data.records.length} of {data.totalRecords} usage records.</p>}</> : <p>No usage records.</p>}</section>
          <section><h3>Import JSONL</h3>
            <p>Only token counts, model, cost and timestamps are stored. Prompts and credential fields are discarded, secret-like model labels are redacted, and ingestion is capped at 16 MB / 5,000 lines / 512 KB per line.</p>
            <form className="settings-form" onSubmit={ingest}>
            <label>Agent ID <input required value={agentId} onChange={e => setAgentId(e.target.value)} /></label>
            <label>Local JSONL path <input required value={path} onChange={e => setPath(e.target.value)} /></label>
            <button className="settings-primary" disabled={busy || !agentId.trim() || !path.trim()}>Import</button>
          </form></section>
        </>}
        {data.tab === 'Audit' && <>
          <p>Global audit log · {number.format(data.stats.totalEvents)} events</p>
          <form className="settings-form" onSubmit={e => { e.preventDefault(); setFilter(category.trim()); }}><label>Category <input value={category} onChange={e => setCategory(e.target.value)} placeholder="All categories" /></label><button>Filter</button></form>
          <button disabled={busy} onClick={exportAudit}>Export global log</button>
          <p>The backend limits exports to the most recent 5 MB.</p>
          <section><h3>Recent entries</h3>{data.entries.length ? <><ul>{data.entries.map(entry => <li key={entry.id}>
            <strong>{entry.category} · {entry.action}</strong> — {entry.actor} <small>{date(entry.timestampMs)}</small>
            <AuditDetail detail={entry.detail} />
          </li>)}</ul>{data.totalEntries > data.entries.length && <p className="settings-truncation" role="status">Showing the newest {data.entries.length} of {data.totalEntries} audit entries.</p>}</> : <p>No audit entries.</p>}</section>
        </>}
        {data.tab === 'Harness' && <>
          <p>Global harness state</p>
          <section><h3>File leases</h3>{data.leases.length ? <><ul>{data.leases.map((lease, index) => <li key={index}>
            <strong>{lease.taskId}</strong> · {lease.agentId} · {lease.patterns.slice(0, 25).join(', ')}{lease.patterns.length > 25 ? ` … +${lease.patterns.length - 25} more` : ''}
          </li>)}</ul>{data.totalLeases > data.leases.length && <p className="settings-truncation" role="status">Showing the first {data.leases.length} of {data.totalLeases} leases.</p>}</> : <p>No active leases.</p>}</section>
          <section><h3>Handoffs</h3>{data.handoffs.length ? <><ul>{data.handoffs.map((handoff, index) => <li key={index}>
            <strong>{handoff.taskId}</strong> · {handoff.fromAgent} → {handoff.toAgent} · {handoff.verifyStatus}
            <p>{handoff.goal} · {handoff.nextStep}</p><small>{date(handoff.createdAt)}</small>
          </li>)}</ul>{data.totalHandoffs > data.handoffs.length && <p className="settings-truncation" role="status">Showing the first {data.handoffs.length} of {data.totalHandoffs} handoffs.</p>}</> : <p>No handoffs.</p>}</section>
          <section><h3>Circuit breakers</h3>{data.breakers.length ? <><ul>{data.breakers.map(breaker => <li key={breaker.agentId}>
            {breaker.agentId} · {breaker.state} · {breaker.consecutiveFailures} consecutive failures
          </li>)}</ul>{data.totalBreakers > data.breakers.length && <p className="settings-truncation" role="status">Showing the first {data.breakers.length} of {data.totalBreakers} breaker records.</p>}</> : <p>No breaker records.</p>}</section>
        </>}
      </>}
      {actionStatus && <p role="status">{actionStatus}</p>}
    </>}
  </main>;
}
