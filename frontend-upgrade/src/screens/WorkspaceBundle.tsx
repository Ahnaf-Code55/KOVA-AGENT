import { useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { bundleImportPayload, parseBundleImportSummary } from '../desktopIpc';
import type { BundleImportSummary } from '../desktopIpc';
import './ops.css';
import './ops-v1.css';

// Workspace Bundle Import/Export (Issue #184, integration tracked in #205).
// The backend allowlist guarantees zero secrets in the export; import always
// previews via a dry run before anything is written.
export default function WorkspaceBundle() {
  const available = isTauri();
  const [exportBusy, setExportBusy] = useState(false);
  const [exportText, setExportText] = useState('');
  const [exportError, setExportError] = useState('');
  const [importText, setImportText] = useState('');
  const [preview, setPreview] = useState<BundleImportSummary | null>(null);
  const [previewFor, setPreviewFor] = useState('');
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState('');
  const [importNotice, setImportNotice] = useState('');

  async function handleExport() {
    if (!available || exportBusy) return;
    setExportBusy(true);
    setExportError('');
    try {
      const text = await invoke<unknown>('workspace_bundle_export');
      if (typeof text !== 'string' || !text.trim()) throw new Error('Malformed bundle export response.');
      setExportText(text);
      const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'kova-workspace-bundle.json';
      link.click();
      URL.revokeObjectURL(url);
    } catch (reason) {
      setExportError(String(reason));
    } finally {
      setExportBusy(false);
    }
  }

  async function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setImportError('');
    setImportNotice('');
    setPreview(null);
    setPreviewFor('');
    try {
      setImportText(await file.text());
    } catch (reason) {
      setImportError(String(reason));
    } finally {
      event.target.value = '';
    }
  }

  async function runImport(dryRun: boolean) {
    if (!available || importBusy) return;
    if (!importText.trim()) {
      setImportError('Paste a bundle JSON (or pick a bundle file) first.');
      return;
    }
    setImportBusy(true);
    setImportError('');
    setImportNotice('');
    try {
      const res = await invoke<unknown>(
        'workspace_bundle_import',
        bundleImportPayload(importText, dryRun),
      );
      const summary = parseBundleImportSummary(res);
      if (dryRun) {
        setPreview(summary);
        setPreviewFor(importText);
      } else {
        setPreview(null);
        setPreviewFor('');
        setImportNotice(
          `Imported: ${summary.reflectionsImported} reflection(s), ${summary.routesCount} route(s); budgets updated.`,
        );
      }
    } catch (reason) {
      if (!dryRun) {
        setPreview(null);
        setPreviewFor('');
      }
      setImportError(String(reason));
    } finally {
      setImportBusy(false);
    }
  }

  function handlePreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void runImport(true);
  }

  const previewMatchesText = preview !== null && previewFor === importText;

  return (
    <section className="kova-ops-panel" aria-labelledby="workspace-bundle-heading">
      <div className="kova-ops-head">
        <h2 id="workspace-bundle-heading">Workspace bundle</h2>
        <span className="kova-ops-meta">Budgets, reflections &amp; router config — zero secrets by allowlist</span>
      </div>
      {!available ? (
        <p role="status" className="ops-notice">Open the Tauri desktop app to export or import a workspace bundle.</p>
      ) : (
        <>
          <div className="kova-ops-row">
            <button type="button" className="kova-ops-primary" disabled={exportBusy} onClick={() => void handleExport()}>
              {exportBusy ? 'Exporting.' : 'Export bundle'}
            </button>
            <span className="ops-hint">Downloads <code>kova-workspace-bundle.json</code>; no tokens or vault secrets are included.</span>
          </div>
          {exportError && <div className="ops-alert" role="alert"><span>{exportError}</span></div>}
          {exportText && (
            <details>
              <summary>Last export preview</summary>
              <pre>{exportText.slice(0, 2000)}{exportText.length > 2000 ? '\n…' : ''}</pre>
            </details>
          )}

          <form className="kova-ops-form" onSubmit={handlePreview}>
            <div className="kova-ops-field">
              <label htmlFor="bundle-import-json">Bundle JSON to import</label>
              <textarea
                id="bundle-import-json"
                rows={8}
                value={importText}
                placeholder='{"schemaVersion":1,…}'
                onChange={e => {
                  setImportText(e.target.value);
                  setImportNotice('');
                  if (previewFor && previewFor !== e.target.value) {
                    setPreview(null);
                    setPreviewFor('');
                  }
                }}
              />
            </div>
            <div className="kova-ops-row">
              <input type="file" accept="application/json,.json" aria-label="Pick a bundle file" onChange={e => void handleFile(e)} />
              <button type="submit" className="ops-btn" disabled={importBusy || !importText.trim()}>
                {importBusy ? 'Previewing.' : 'Preview import (dry run)'}
              </button>
              <button
                type="button"
                className="kova-ops-primary"
                disabled={importBusy || !previewMatchesText}
                onClick={() => void runImport(false)}
              >
                Confirm import
              </button>
              <span className="ops-hint">Confirm unlocks only after a dry-run preview of the exact same text.</span>
            </div>
          </form>
          {importError && <div className="ops-alert" role="alert"><span>{importError}</span></div>}
          {importNotice && <p className="ops-success" role="status">{importNotice}</p>}
          {previewMatchesText && preview && (
            <div className="kova-ops-card" role="status">
              <div className="kova-ops-card-head"><strong>Import preview (nothing written yet)</strong></div>
              <p className="kova-ops-meta">Schema v{preview.schemaVersion} · budgets {preview.budgetsUpdated ? 'would be replaced' : 'unchanged'} · {preview.reflectionsImported} reflection(s) · {preview.routesCount} route(s)</p>
            </div>
          )}
        </>
      )}
    </section>
  );
}
