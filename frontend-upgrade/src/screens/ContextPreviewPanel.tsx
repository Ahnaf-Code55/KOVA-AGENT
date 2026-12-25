import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { sanitizeContextError, validateRepoCwd } from '../contextExplorer';
import { MAX_REF_TEXT, parseDiscovery, parseRefPreviews, validateRefText } from '../contextPreview';
import type { Discovery, RefPreview } from '../contextPreview';
import { formatBytes } from '../governorEvals';
import { EmptyState } from '../UiStates';

export default function ContextPreviewPanel() {
  const [repo, setRepo] = useState('');
  const [text, setText] = useState('');
  const [discovery, setDiscovery] = useState<Discovery | null>(null);
  const [refs, setRefs] = useState<RefPreview[]>([]);
  const [discoveryError, setDiscoveryError] = useState('');
  const [refError, setRefError] = useState('');
  const [discovering, setDiscovering] = useState(false);
  const [previewing, setPreviewing] = useState(false);

  useEffect(() => {
    let active = true;
    setDiscovery(null);
    setDiscoveryError('');
    setDiscovering(false);
    const timer = window.setTimeout(async () => {
      setDiscovering(true);
      try {
        const repoCwd = validateRepoCwd(repo);
        const result = parseDiscovery(await invoke<unknown>('ox_discover_context', { repoCwd }));
        if (active) setDiscovery(result);
      } catch (error) {
        if (active) setDiscoveryError(sanitizeContextError(error));
      } finally {
        if (active) setDiscovering(false);
      }
    }, 350);
    return () => { active = false; window.clearTimeout(timer); };
  }, [repo]);

  useEffect(() => {
    let active = true;
    setRefs([]);
    setRefError('');
    setPreviewing(false);
    if (!/(?:^|\s)@/.test(text)) return;
    const timer = window.setTimeout(async () => {
      setPreviewing(true);
      try {
        const repoCwd = validateRepoCwd(repo);
        const result = parseRefPreviews(await invoke<unknown>('ox_expand_refs', { text: validateRefText(text), repoCwd }));
        if (active) setRefs(result);
      } catch (error) {
        if (active) setRefError(sanitizeContextError(error));
      } finally {
        if (active) setPreviewing(false);
      }
    }, 350);
    return () => { active = false; window.clearTimeout(timer); };
  }, [repo, text]);

  return <div className="ctx-panel">
    <div className="kova-ops-panel ctx-form">
      <div className="kova-ops-head"><div>
        <h2>Project context</h2>
        <p className="ops-hint">Discover repository instructions and preview references as you type.</p>
      </div></div>
      <div className="kova-ops-field">
        <label htmlFor="ctx-preview-repo">Repository root (optional)</label>
        <input id="ctx-preview-repo" value={repo} maxLength={1024} onChange={e => setRepo(e.target.value)}
          placeholder="Backend working directory" autoComplete="off" spellCheck={false} />
      </div>
    </div>

    <section className="kova-ops-panel" aria-labelledby="ctx-discovery-heading">
      <div className="kova-ops-head">
        <h2 id="ctx-discovery-heading">Discovered instruction files</h2>
        {discovery && <span className="kova-ops-badge">{formatBytes(discovery.totalBytes)}</span>}
      </div>
      {discovering && <p role="status">Discovering files…</p>}
      {discoveryError && <p className="ctx-form-error" role="alert">{discoveryError}</p>}
      {discovery && (discovery.files.length ? <ul className="ctx-path-list ctx-preview-files">
        {discovery.files.map(file => <li key={file.path}>
          <code>{file.path}</code><span>{formatBytes(file.bytes)}{file.truncated ? ' · truncated' : ''}</span>
        </li>)}
      </ul> : <EmptyState title="No instruction files found" description="Supported project instruction files will appear here." />)}
    </section>

    <section className="kova-ops-panel" aria-labelledby="ctx-refs-heading">
      <div className="kova-ops-head"><div>
        <h2 id="ctx-refs-heading">Reference preview</h2>
        <p className="ops-hint">Use @path/to/file or @diff to preview repository context.</p>
      </div></div>
      <div className="kova-ops-field">
        <label htmlFor="ctx-ref-text">Prompt text</label>
        <textarea id="ctx-ref-text" className="ctx-code-input" value={text} maxLength={MAX_REF_TEXT}
          onChange={e => setText(e.target.value)} placeholder="Review @src/App.tsx and @diff" spellCheck={false} />
      </div>
      {previewing && <p role="status">Loading reference previews…</p>}
      {refError && <p className="ctx-form-error" role="alert">{refError}</p>}
      <div className="ctx-preview-results" aria-live="polite">
        {refs.map((ref, index) => <article className="ctx-card" key={`${ref.token}-${index}`}>
          <header className="ctx-card-head"><code>{ref.token}</code>
            <span className="kova-ops-badge" data-state={ref.ok ? 'ok' : 'open'}>{ref.ok ? formatBytes(ref.bytes) : 'Unavailable'}</span>
          </header>
          {ref.ok ? <pre className="ctx-code ctx-preview-code" tabIndex={0} aria-label={`Preview of ${ref.token}`}>{ref.content || 'Empty file or diff.'}</pre>
            : <p className="ctx-form-error">{ref.content}</p>}
        </article>)}
      </div>
    </section>
  </div>;
}
