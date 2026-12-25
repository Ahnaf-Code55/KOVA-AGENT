import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { sanitizeContextError, validateRepoCwd } from '../contextExplorer';
import { parseLspReport } from '../lspDiagnostics';
import type { LspLanguage, LspReport, LspSeverity } from '../lspDiagnostics';
import { createRequestGate } from '../governorEvals';
import { EmptyState, LoadingSkeleton } from '../UiStates';

export default function LspDiagnosticsPanel() {
  const [repo, setRepo] = useState('');
  const [lang, setLang] = useState<LspLanguage>('all');
  const [fileFilter, setFileFilter] = useState('');
  const [severity, setSeverity] = useState<LspSeverity>('all');
  const [report, setReport] = useState<LspReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const gate = useRef(createRequestGate());
  useEffect(() => () => gate.current.invalidate(), []);

  function clear() {
    setReport(null);
    setError('');
  }

  async function run() {
    if (loading) return;
    const token = gate.current.next();
    clear();
    setLoading(true);
    try {
      const repoCwd = validateRepoCwd(repo);
      const result = parseLspReport(await invoke<unknown>('harness_lsp_diagnostics', {
        repoCwd, lang, fileFilter: fileFilter.trim() || null, severityFilter: severity,
      }));
      if (gate.current.isCurrent(token)) setReport(result);
    } catch (reason) {
      if (gate.current.isCurrent(token)) setError(sanitizeContextError(reason));
    } finally {
      if (gate.current.isCurrent(token)) setLoading(false);
    }
  }

  return <div className="ctx-panel">
    <section className="kova-ops-panel ctx-form" aria-labelledby="ctx-lsp-heading">
      <div className="kova-ops-head"><div>
        <h2 id="ctx-lsp-heading">Compiler diagnostics</h2>
        <p className="ops-hint">Run local Rust, TypeScript and Python checks for a trusted repository.</p>
      </div></div>
      <div className="ctx-fields">
        <div className="kova-ops-field ctx-field--wide">
          <label htmlFor="ctx-lsp-repo">Repository root (optional)</label>
          <input id="ctx-lsp-repo" value={repo} maxLength={1024} disabled={loading} autoComplete="off" spellCheck={false}
            placeholder="Backend working directory" onChange={e => { setRepo(e.target.value); clear(); }} />
        </div>
        <div className="kova-ops-field">
          <label htmlFor="ctx-lsp-lang">Toolchain</label>
          <select id="ctx-lsp-lang" value={lang} disabled={loading}
            onChange={e => { setLang(e.target.value as LspLanguage); clear(); }}>
            <option value="all">Rust, TypeScript and Python</option>
            <option value="rust">Rust</option>
            <option value="ts">TypeScript</option>
            <option value="python">Python</option>
          </select>
        </div>
        <div className="kova-ops-field">
          <label htmlFor="ctx-lsp-file">File contains (optional)</label>
          <input id="ctx-lsp-file" value={fileFilter} maxLength={256} disabled={loading} placeholder="e.g. src/"
            onChange={e => { setFileFilter(e.target.value); clear(); }} />
        </div>
        <div className="kova-ops-field">
          <span id="ctx-lsp-severity">Severity</span>
          <div className="kova-ops-row" role="group" aria-labelledby="ctx-lsp-severity">
            {(['all', 'error', 'warning'] as const).map(item => <button key={item} type="button"
              className={`ops-btn ${severity === item ? 'kova-ops-primary' : ''}`} aria-pressed={severity === item}
              disabled={loading} onClick={() => { setSeverity(item); clear(); }}>{item}</button>)}
          </div>
        </div>
      </div>
      <div className="kova-ops-row">
        <button type="button" className="ops-btn ctx-primary" disabled={loading} onClick={() => void run()}>
          {loading ? 'Running checks…' : 'Run diagnostics'}
        </button>
        <span className="ops-hint">Compiler checks run locally and may execute project build scripts.</span>
      </div>
    </section>
    {loading && <LoadingSkeleton label="Running compiler checks…" count={3} variant="row" />}
    {error && <div className="ops-alert" role="alert">{error}</div>}
    {report && <section className="kova-ops-panel ctx-form" aria-labelledby="ctx-lsp-results">
      <div className="kova-ops-head">
        <h2 id="ctx-lsp-results">Diagnostic results</h2>
        <span className="kova-ops-badge">{report.errorCount} {report.errorCount === 1 ? 'error' : 'errors'} · {report.warningCount} {report.warningCount === 1 ? 'warning' : 'warnings'}</span>
      </div>
      <p className="ops-hint">Ran {report.toolsRun.join(', ') || 'no tools'}
        {report.toolsSkipped.length > 0 && ` · Skipped ${report.toolsSkipped.join(', ')}`}</p>
      {!report.toolsRun.length ? <p role="status">No matching compiler checks ran. Check the repository and installed toolchains.</p>
        : <>
        {!report.ok && !report.errorCount && <p role="status">A check failed without a visible error. Try clearing the filters.</p>}
        {report.diagnostics.length ? <ul className="ctx-issue-list">
          {report.diagnostics.map((d, i) => <li key={i} data-severity={d.severity}>
            <span className="ctx-line-chip">{d.severity}</span>
            <code>{d.file}:{d.line}:{d.column}</code>
            <span>{d.message}</span><small>{d.source}</small>
          </li>)}
        </ul> : <EmptyState title="No matching diagnostics" description="Try changing the filters to see more results." />}</>}
      {report.diagnostics.length === 60 && <p className="ops-hint">Showing up to 60 diagnostics.</p>}
    </section>}
  </div>;
}
