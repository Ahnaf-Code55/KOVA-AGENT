import { useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { formatUsdCost } from '../formatUsdCost';
import './diagnostics.css';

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
type Data =
  | { tab: 'Usage'; summary: UsageSummary; records: UsageRecord[] }
  | { tab: 'Audit'; stats: AuditStats; entries: AuditEntry[] }
  | { tab: 'Harness'; leases: Lease[]; handoffs: Handoff[]; breakers: Breaker[] };

const tabs: Tab[] = ['Usage', 'Audit', 'Harness'];
const number = new Intl.NumberFormat();
const date = (ms: number) => new Date(ms).toLocaleString();

async function loadDiagnostics(tab: Tab, workspaceId: string, category: string): Promise<Data> {
  if (tab === 'Usage') {
    const [summary, records] = await Promise.all([
      invoke<UsageSummary>('usage_summary', { workspaceId }),
      invoke<UsageRecord[]>('usage_list', { workspaceId, limit: 100 }),
    ]);
    return { tab, summary, records };
  }
  if (tab === 'Audit') {
    const [stats, entries] = await Promise.all([
      invoke<AuditStats>('audit_stats'),
      invoke<AuditEntry[]>('audit_list', { limit: 100, category: category || null }),
    ]);
    return { tab, stats, entries };
  }
  const [leases, handoffs, breakers] = await Promise.all([
    invoke<Lease[]>('harness_lease_list'),
    invoke<Handoff[]>('harness_handoff_list'),
    invoke<Breaker[]>('harness_breaker_status'),
  ]);
  return { tab, leases, handoffs, breakers };
}

function Breakdown({ title, rows }: { title: string; rows: UsageBucket[] }) {
  const maxTokens = rows.reduce((max, row) => Math.max(max, row.inputTokens + row.outputTokens + row.cacheReadTokens), 1);
  return <section><h3>{title}</h3>{rows.length ? <div className="settings-table" tabIndex={0} role="region" aria-label={title}><table><thead><tr><th>Name</th><th>Turns</th><th>Tokens</th><th>Cost</th></tr></thead>
    <tbody>{rows.map(row => <tr key={row.key}><td>{row.key}</td><td>{number.format(row.turns)}</td>
      <td>{number.format(row.inputTokens + row.outputTokens + row.cacheReadTokens)} <meter min={0} max={maxTokens} value={row.inputTokens + row.outputTokens + row.cacheReadTokens} aria-label={`${row.key} relative token usage`} /></td><td>{formatUsdCost(row.costUsd)}</td></tr>)}</tbody>
  </table></div> : <p className="settings-state">No usage recorded.</p>}</section>;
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

  return <main className="kova-diagnostics kova-settings">
    <header className="settings-heading"><div><h1>Diagnostics</h1><p>Inspect usage, audit records, and harness activity</p></div>
      <button type="button" disabled={!available} onClick={() => setRevision(value => value + 1)}>Refresh</button></header>
    {!available ? <p role="status">Backend unavailable. Open the Tauri desktop app to view diagnostics.</p> : <>
      <nav aria-label="Diagnostics views">{tabs.map(item => <button type="button" key={item}
        aria-pressed={tab === item} onClick={() => { setTab(item); setActionStatus(''); }}>{item}</button>)}</nav>
      {error ? <p role="alert">Could not load diagnostics. {error}</p> : !data || data.tab !== tab ? <p className="settings-state" role="status">Loading diagnostics…</p> : <>
        {data.tab === 'Usage' && <>
          <p>Workspace <strong>{workspaceId}</strong></p>
          <div className="kova-metrics">
            <div><strong>{number.format(data.summary.turns)}</strong>Turns</div>
            <div><strong>{number.format(data.summary.totalTokens)}</strong>Tokens</div>
            <div><strong>{data.summary.cacheHitPct.toFixed(1)}%</strong>Cache hit</div>
            {data.summary.estimatedCacheSavingsUsd !== undefined && <div><strong>{formatUsdCost(data.summary.estimatedCacheSavingsUsd)}</strong>Cache savings</div>}
            <div><strong>{formatUsdCost(data.summary.totalCostUsd)}</strong>Cost</div>
          </div>
          <Breakdown title="By agent" rows={data.summary.byAgent} /><Breakdown title="By model" rows={data.summary.byModel} />
          <section><h3>Recent usage</h3>{data.records.length ? <ul>{data.records.map(record =>
            <li key={record.id}>{record.agentId} · {record.model} · {number.format(record.inputTokens + record.outputTokens + record.cacheReadTokens)} tokens · {formatUsdCost(record.costUsd)} · {date(record.createdAt)}</li>
          )}</ul> : <p>No usage records.</p>}</section>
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
          <section><h3>Recent entries</h3>{data.entries.length ? <ul>{data.entries.map(entry => <li key={entry.id}>
            <strong>{entry.category} · {entry.action}</strong> — {entry.actor} <small>{date(entry.timestampMs)}</small>
            <details><summary>Details</summary><pre>{JSON.stringify(entry.detail, null, 2)}</pre></details>
          </li>)}</ul> : <p>No audit entries.</p>}</section>
        </>}
        {data.tab === 'Harness' && <>
          <p>Global harness state</p>
          <section><h3>File leases</h3>{data.leases.length ? <ul>{data.leases.map((lease, index) => <li key={index}>
            <strong>{lease.taskId}</strong> · {lease.agentId} · {lease.patterns.join(', ')}
          </li>)}</ul> : <p>No active leases.</p>}</section>
          <section><h3>Handoffs</h3>{data.handoffs.length ? <ul>{data.handoffs.map((handoff, index) => <li key={index}>
            <strong>{handoff.taskId}</strong> · {handoff.fromAgent} → {handoff.toAgent} · {handoff.verifyStatus}
            <p>{handoff.goal} · {handoff.nextStep}</p><small>{date(handoff.createdAt)}</small>
          </li>)}</ul> : <p>No handoffs.</p>}</section>
          <section><h3>Circuit breakers</h3>{data.breakers.length ? <ul>{data.breakers.map(breaker => <li key={breaker.agentId}>
            {breaker.agentId} · {breaker.state} · {breaker.consecutiveFailures} consecutive failures
          </li>)}</ul> : <p>No breaker records.</p>}</section>
        </>}
      </>}
      {actionStatus && <p role="status">{actionStatus}</p>}
    </>}
  </main>;
}
