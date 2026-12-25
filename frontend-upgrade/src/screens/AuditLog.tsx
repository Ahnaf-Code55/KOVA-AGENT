import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import {
  auditCategories,
  buildExportFilename,
  filterAuditEntries,
  formatAuditTimestamp,
  parseAuditList,
  parseAuditStats,
} from '../audit';
import type { AuditEntry, AuditStats } from '../audit';
import { EmptyState, LoadingSkeleton } from '../UiStates';
import { Icon } from './work-icons';
import OpsPreviewGrid from './OpsPreviewGrid';
import './diagnostics.css';
import './ops.css';
import './ops-v1.css';

export default function AuditLog() {
  const available = isTauri();
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [stats, setStats] = useState<AuditStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [category, setCategory] = useState('all');
  const [limit, setLimit] = useState(100);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const [notice, setNotice] = useState('');

  const loadGate = useRef(0);
  const exportGate = useRef(false);

  const load = useCallback(async () => {
    if (!available) return;
    const token = ++loadGate.current;
    setLoading(true);
    setError('');
    try {
      const [listRaw, statsRaw] = await Promise.all([
        invoke<unknown>('audit_list', { limit, category: category === 'all' ? null : category }),
        invoke<unknown>('audit_stats'),
      ]);
      if (loadGate.current !== token) return;
      const parsedEntries = parseAuditList(listRaw);
      const parsedStats = parseAuditStats(statsRaw);
      setEntries(parsedEntries);
      setStats(parsedStats);
    } catch (reason) {
      if (loadGate.current !== token) return;
      setError(String(reason));
    } finally {
      if (loadGate.current === token) setLoading(false);
    }
  }, [available, limit, category]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => () => {
    loadGate.current += 1;
  }, []);

  const categories = Array.from(new Set([
    ...auditCategories(entries),
    ...Object.keys(stats?.byCategory ?? {}),
  ])).sort((a, b) => a.localeCompare(b));
  const filtered = filterAuditEntries(entries, category === 'all' ? null : category);

  async function handleExport() {
    if (!available || exportGate.current) return;
    exportGate.current = true;
    setExporting(true);
    setExportError('');
    setNotice('');
    try {
      const raw = await invoke<unknown>('audit_export');
      if (typeof raw !== 'string') throw new Error('Malformed export response.');
      const blob = new Blob([raw], { type: 'application/x-ndjson' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = buildExportFilename();
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(`Exported ${raw.split('\n').filter(Boolean).length} audit entries.`);
    } catch (reason) {
      setExportError(String(reason));
    } finally {
      exportGate.current = false;
      setExporting(false);
    }
  }

  async function handleCopy() {
    if (!available || exportGate.current) return;
    exportGate.current = true;
    setExporting(true);
    setExportError('');
    setNotice('');
    try {
      const raw = await invoke<unknown>('audit_export');
      if (typeof raw !== 'string') throw new Error('Malformed export response.');
      await navigator.clipboard.writeText(raw);
      setNotice('Copied audit JSONL to clipboard.');
    } catch (reason) {
      setExportError(String(reason));
    } finally {
      exportGate.current = false;
      setExporting(false);
    }
  }

  return (
    <main className="kova-diagnostics kova-ops ops-v1">
      <header>
        <div>
          <span className="ops-eyebrow">Operations · Audit</span>
          <h1>Audit log</h1>
          <p>Review recorded audit events and export them as JSONL. Audit entries are never mutated from this screen.</p>
        </div>
        <button type="button" className="ops-btn" disabled={!available || loading} onClick={() => void load()}>
          <Icon name="activity" size={15} />
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </header>

      {!available ? (
        <OpsPreviewGrid
          message="Open the Tauri desktop app to inspect recorded audit events and export JSONL logs."
          capabilities={[
            { icon: 'list', title: 'Append-only event log', description: 'Review every recorded security, relay, and harness event without mutation.', command: 'audit_list' },
            { icon: 'activity', title: 'Audit summary stats', description: 'Inspect total events, earliest/latest timestamps, and per-category counts.', command: 'audit_stats' },
            { icon: 'folder', title: 'Category filtering', description: 'Narrow the event stream by action category to trace specific operations.', command: 'category filter' },
            { icon: 'file-text', title: 'JSONL export', description: 'Copy or download the full global audit log in newline-delimited JSON.', command: 'audit_export' },
          ]}
        />
      ) : (
        <>
          {error && (
            <div className="ops-alert" role="alert">
              <span>Could not load audit log. {error}</span>
              <button type="button" className="ops-btn ops-btn--sm" onClick={() => void load()} disabled={loading}>
                Retry
              </button>
            </div>
          )}

          {stats && (
            <section className="kova-ops-panel" aria-labelledby="audit-stats-heading">
              <div className="kova-ops-head">
                <h2 id="audit-stats-heading">Summary</h2>
                <span className="kova-ops-meta">{stats.totalEvents} total events</span>
              </div>
              <div className="kova-metrics" aria-label="Audit summary">
                <div><small>Total events</small><strong>{stats.totalEvents}</strong></div>
                <div><small>Earliest</small><strong>{stats.earliestMs === null ? '—' : formatAuditTimestamp(stats.earliestMs)}</strong></div>
                <div><small>Latest</small><strong>{stats.latestMs === null ? '—' : formatAuditTimestamp(stats.latestMs)}</strong></div>
                <div><small>Categories</small><strong>{Object.keys(stats.byCategory).length}</strong></div>
              </div>
              {Object.keys(stats.byCategory).length > 0 && (
                <div className="kova-ops-table-wrap">
                  <table>
                    <thead>
                      <tr><th>Category</th><th>Count</th></tr>
                    </thead>
                    <tbody>
                      {Object.entries(stats.byCategory).map(([cat, count]) => (
                        <tr key={cat}>
                          <td>{cat}</td>
                          <td>{count}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          <section className="kova-ops-panel" aria-labelledby="audit-filter-heading">
            <div className="kova-ops-head">
              <h2 id="audit-filter-heading">Events</h2>
              <span className="kova-ops-meta">{filtered.length} shown</span>
            </div>
            <div className="kova-ops-fields">
              <div className="kova-ops-field">
                <label htmlFor="audit-category">Category filter</label>
                <select id="audit-category" value={category} onChange={(e) => setCategory(e.target.value)}>
                  <option value="all">All categories</option>
                  {categories.map((cat) => (
                    <option key={cat} value={cat}>{cat}</option>
                  ))}
                </select>
              </div>
              <div className="kova-ops-field">
                <label htmlFor="audit-limit">Limit</label>
                <select id="audit-limit" value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                  <option value={250}>250</option>
                  <option value={500}>500</option>
                </select>
              </div>
            </div>
            <div className="kova-ops-row">
              <button type="button" className="ops-btn" disabled={exporting} onClick={() => void handleCopy()}>
                <Icon name="file-text" size={14} />
                {exporting ? 'Working…' : 'Copy JSONL'}
              </button>
              <button type="button" className="kova-ops-primary" disabled={exporting} onClick={() => void handleExport()}>
                <Icon name="file-text" size={14} />
                {exporting ? 'Exporting…' : 'Download JSONL'}
              </button>
              <span className="ops-hint">Read-only export. Audit entries are never modified.</span>
            </div>
            {exportError && <div className="ops-alert" role="alert"><span>{exportError}</span></div>}
            {notice && <p role="status" className="ops-notice">{notice}</p>}

            {loading && !entries.length ? (
              <LoadingSkeleton label="Loading audit entries…" count={5} variant="row" />
            ) : filtered.length === 0 ? (
              <EmptyState title="No audit entries recorded yet." description="Audit events will appear here once recorded by the backend." />
            ) : (
              <div className="kova-ops-table-wrap">
                <table>
                  <thead>
                    <tr><th>Timestamp</th><th>Category</th><th>Action</th><th>Actor</th><th>Detail</th></tr>
                  </thead>
                  <tbody>
                    {filtered.map((entry) => (
                      <tr key={entry.id}>
                        <td>{formatAuditTimestamp(entry.timestampMs)}</td>
                        <td>{entry.category}</td>
                        <td>{entry.action}</td>
                        <td>{entry.actor}</td>
                        <td><code>{JSON.stringify(entry.detail)}</code></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </main>
  );
}
