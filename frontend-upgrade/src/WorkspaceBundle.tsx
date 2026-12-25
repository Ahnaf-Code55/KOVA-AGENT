import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isWorkspaceBundle, parseWorkspaceBundle, isBundleImportSummary, parseBundleImportSummary, type BundleImportSummary } from './governorEvals';

type ExportStatus = 'ready' | 'exporting' | 'error';
type ImportStatus = 'ready' | 'importing' | 'previewing' | 'applied' | 'error';

type BundleImportSummaryUI = {
  dryRun: boolean;
  schemaVersion: number;
  budgetsUpdated: boolean;
  reflectionsImported: number;
  routesCount: number;
};

function useExportBundle(): {
  status: ExportStatus;
  json: string | null;
  error: string | null;
  exportBundle: () => Promise<void>;
} {
  const [status, setStatus] = useState<ExportStatus>('ready');
  const [json, setJson] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const exportBundle = async () => {
    setStatus('exporting');
    setError(null);
    try {
      const result = await invoke<string>('workspace_bundle_export');
      const parsed = parseWorkspaceBundle(result);
      setJson(JSON.stringify(parsed, null, 2));
      setStatus('ready');
    } catch (reason) {
      setError(String(reason));
      setStatus('error');
    }
  };

  return { status, json, error, exportBundle };
}

function useImportBundle(): {
  status: ImportStatus;
  summary: BundleImportSummaryUI | null;
  importError: string | null;
  bundleJson: string;
  setBundleJson: (v: string) => void;
  setSummary: (v: BundleImportSummaryUI | null) => void;
  previewImport: () => Promise<void>;
  applyImport: () => Promise<void>;
} {
  const [status, setStatus] = useState<ImportStatus>('ready');
  const [summary, setSummary] = useState<BundleImportSummaryUI | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [bundleJson, setBundleJson] = useState<string>('');

  const previewImport = async () => {
    if (!bundleJson.trim()) {
      setImportError('Bundle JSON is empty');
      return;
    }
    setStatus('previewing');
    setImportError(null);
    try {
      const result = await invoke<BundleImportSummary>('workspace_bundle_import', { bundleJson, dryRun: true });
      const parsed = parseBundleImportSummary(result);
      setSummary(parsed);
      setStatus('ready');
    } catch (reason) {
      setImportError(String(reason));
      setStatus('ready');
    }
  };

  const applyImport = async () => {
    if (!bundleJson.trim()) {
      setImportError('Bundle JSON is empty');
      return;
    }
    setStatus('importing');
    setImportError(null);
    try {
      const result = await invoke<BundleImportSummary>('workspace_bundle_import', { bundleJson, dryRun: false });
      const parsed = parseBundleImportSummary(result);
      setSummary(parsed);
      setStatus('applied');
    } catch (reason) {
      setImportError(String(reason));
      setStatus('ready');
    }
  };

  return {
    status,
    summary,
    importError,
    bundleJson,
    setBundleJson,
    setSummary,
    previewImport,
    applyImport,
  };
}

export default function WorkspaceBundle() {
  const { status: exportStatus, json: exportJson, error: exportError, exportBundle } = useExportBundle();
  const {
    status: importStatus,
    summary,
    importError,
    bundleJson,
    setBundleJson,
    setSummary,
    previewImport,
    applyImport,
  } = useImportBundle();

  return (
    <section className="bundle-transfer-section">
      <h3>Workspace bundle</h3>

      {/* Export section */}
      {exportStatus === 'ready' && (
        <>
          <button className="settings-primary" onClick={exportBundle}>
            Export workspace bundle
          </button>
          <small className="muted">
            Exports budgets, reflections, and router config (secret names only).
          </small>
        </>
      )}

      {exportStatus === 'exporting' && <p>Exporting bundle…</p>}

      {exportStatus === 'error' && (
        <>
          <p role="alert">Export failed: {exportError}</p>
          <button className="settings-primary" onClick={exportBundle}>
            Retry
          </button>
        </>
      )}

      {exportStatus === 'ready' && exportJson && (
        <>
          <p className="muted small">
            <button className="small-button" onClick={() => navigator.clipboard.writeText(exportJson!)}>
              Copy bundle JSON
            </button>
          </p>
        </>
      )}

      {/* Import section */}
      <div className="bundle-import-section">
        <label>Import bundle JSON
          <textarea
            value={bundleJson}
            onChange={event => setBundleJson(event.target.value)}
            placeholder='Paste exported bundle JSON here'
            rows={5}
            disabled={importStatus !== 'ready'}
          /></label>
        {importError && <p role="alert">{importError}</p>}
        <div className="bundle-actions">
          {importStatus === 'ready' && (
            <>
              <button onClick={previewImport} disabled={!bundleJson.trim()}>
                Preview import
              </button>
            </>
          )}
          {importStatus === 'previewing' && <p>Previewing import…</p>}
          {importStatus === 'applied' && (
            <>
              <p>Import applied successfully.</p>
              <button onClick={() => setSummary(null)}>Reset</button>
            </>
          )}
          {importStatus === 'error' && (
            <>
              <p role="alert">Import failed: {importError}</p>
              <button onClick={previewImport}>Retry preview</button>
            </>
          )}
        </div>

        {summary && importStatus !== 'applied' && importStatus !== 'error' && (
          <div className="bundle-summary">
            <p><strong>Schema version:</strong> {summary.schemaVersion}</p>
            <p><strong>Budgets updated:</strong> {summary.budgetsUpdated ? 'yes' : 'no'}</p>
            <p><strong>Reflections imported:</strong> {summary.reflectionsImported}</p>
            <p><strong>Routes count:</strong> {summary.routesCount}</p>
          </div>
        )}
      </div>
    </section>
  );
}