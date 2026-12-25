import { useEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import {
  CONTEXT_MAX_SYNTAX_CHARS,
  formatSavedPct,
  normalizeExtension,
  outlineLines,
  parseOutline,
  parseRelatedFiles,
  parseSyntaxCheck,
  previewSyntaxLines,
  sanitizeContextError,
  syntaxErrorLines,
  validateRelativePath,
  validateRepoCwd,
  validateSyntaxContent,
} from '../contextExplorer';
import type { OutlineResult, RelatedFilesResult, SyntaxCheckResult } from '../contextExplorer';
import {
  FS_DIR_DISPLAY_LIMIT,
  parseConfigObject,
  parseDirEntries,
  parseStatInfo,
  stringifyConfig,
  validateConfigPatchText,
  validateFileWriteContent,
  validateFsPath,
} from '../fileBrowser';
import type { DirEntryInfo, StatInfo } from '../fileBrowser';
import { capList } from '../stressLimits';
import { createRequestGate, formatBytes } from '../governorEvals';
import { EmptyState, LoadingSkeleton } from '../UiStates';
import { Icon } from './work-icons';
import LspDiagnosticsPanel from './LspDiagnosticsPanel';
import ContextPreviewPanel from './ContextPreviewPanel';
import './diagnostics.css';
import './ops.css';
import './ops-v1.css';
import './contextExplorer.css';

type TabId = 'graph' | 'outline' | 'syntax' | 'preview' | 'diagnostics' | 'files';

const TABS: { id: TabId; label: string; icon: 'layers' | 'file-text' | 'check-square' }[] = [
  { id: 'graph', label: 'Dependency graph', icon: 'layers' },
  { id: 'outline', label: 'Structural outline', icon: 'file-text' },
  { id: 'syntax', label: 'Syntax gate', icon: 'check-square' },
  { id: 'preview', label: 'Project context', icon: 'file-text' },
  { id: 'diagnostics', label: 'Compiler diagnostics', icon: 'check-square' },
  { id: 'files', label: 'Files & config', icon: 'file-text' },
];

const EXTENSIONS = ['rs', 'ts', 'tsx', 'js', 'jsx', 'py', 'json'];

function FormError({ message }: { message: string }) {
  if (!message) return null;
  return <p className="ctx-form-error" role="alert">{message}</p>;
}

function ContextError({ message, onRetry, busy }: { message: string; onRetry: () => void; busy: boolean }) {
  if (!message) return null;
  return (
    <div className="ops-alert" role="alert">
      <span>{message}</span>
      <button type="button" className="ops-btn ops-btn--sm" onClick={onRetry} disabled={busy}>Retry</button>
    </div>
  );
}

function PathList({
  title,
  hint,
  items,
  emptyTitle,
  emptyDescription,
}: {
  title: string;
  hint: string;
  items: string[];
  emptyTitle: string;
  emptyDescription: string;
}) {
  return (
    <section className="ctx-card" aria-label={title}>
      <header className="ctx-card-head">
        <div>
          <h3>{title}</h3>
          <p>{hint}</p>
        </div>
        <span className="kova-ops-badge">{items.length}</span>
      </header>
      {items.length ? (
        <ul className="ctx-path-list">
          {items.map((item) => (
            <li key={item}>
              <Icon name="file-text" size={14} />
              <code>{item}</code>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState title={emptyTitle} description={emptyDescription} />
      )}
    </section>
  );
}

function DependencyGraphPanel() {
  const [repoCwd, setRepoCwd] = useState('');
  const [path, setPath] = useState('');
  const [maxDepth, setMaxDepth] = useState(2);
  const [result, setResult] = useState<RelatedFilesResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const gate = useRef(createRequestGate());

  useEffect(() => () => { gate.current.invalidate(); }, []);

  async function analyze() {
    if (loading) return;
    let cleanPath: string;
    let cleanRepo: string | null;
    try {
      cleanPath = validateRelativePath(path);
      cleanRepo = validateRepoCwd(repoCwd);
    } catch (reason) {
      setFormError(sanitizeContextError(reason));
      return;
    }
    const depth = [1, 2, 3].includes(maxDepth) ? maxDepth : 2;
    const token = gate.current.next();
    setLoading(true);
    setError('');
    setFormError('');
    setResult(null);
    try {
      const raw = await invoke<unknown>('ox_related_files', {
        path: cleanPath,
        repoCwd: cleanRepo,
        maxDepth: depth,
      });
      if (!gate.current.isCurrent(token)) return;
      setResult(parseRelatedFiles(raw));
    } catch (reason) {
      if (!gate.current.isCurrent(token)) return;
      setError(sanitizeContextError(reason));
    } finally {
      if (gate.current.isCurrent(token)) setLoading(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void analyze();
  }

  function updateField(setter: (value: string) => void, value: string) {
    setter(value);
    setFormError('');
    setError('');
    setResult(null);
  }

  return (
    <div className="ctx-panel">
      <form className="kova-ops-panel ctx-form" onSubmit={submit} noValidate>
        <div className="kova-ops-head">
          <div>
            <h2>Dependency graph</h2>
            <p className="ops-hint">Trace direct imports, reverse callers and bounded transitive neighbors. Read-only.</p>
          </div>
        </div>
        <div className="ctx-fields">
          <div className="kova-ops-field ctx-field--wide">
            <label htmlFor="ctx-graph-path">Target file path (relative)</label>
            <input
              id="ctx-graph-path"
              value={path}
              disabled={loading}
              onChange={(event) => updateField(setPath, event.target.value)}
              placeholder="src-tauri/src/lib.rs"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={Boolean(formError)}
              aria-describedby={formError ? 'ctx-graph-error' : undefined}
            />
          </div>
          <div className="kova-ops-field">
            <label htmlFor="ctx-graph-repo">Repository root (optional)</label>
            <input
              id="ctx-graph-repo"
              value={repoCwd}
              disabled={loading}
              onChange={(event) => updateField(setRepoCwd, event.target.value)}
              placeholder="Backend working directory"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <div className="kova-ops-field ctx-field--depth">
            <label htmlFor="ctx-graph-depth">Max depth</label>
            <select
              id="ctx-graph-depth"
              value={maxDepth}
              disabled={loading}
              onChange={(event) => {
                setMaxDepth(Number(event.target.value));
                setError('');
                setResult(null);
              }}
            >
              <option value={1}>1 · direct only</option>
              <option value={2}>2 · neighbors</option>
              <option value={3}>3 · extended</option>
            </select>
          </div>
        </div>
        <div className="kova-ops-row">
          <button type="submit" className="ops-btn ctx-primary" disabled={loading || !path.trim()}>
            <Icon name="layers" size={15} />
            {loading ? 'Tracing…' : 'Analyze graph'}
          </button>
          <span className="ops-hint">Relative paths only. Traversal, absolute paths and symlink escapes are rejected.</span>
        </div>
        <div id="ctx-graph-error"><FormError message={formError} /></div>
      </form>

      {loading && <LoadingSkeleton label="Tracing imports and callers…" count={4} variant="row" />}
      <ContextError message={error} onRetry={() => void analyze()} busy={loading} />

      {result && (
        <section className="kova-ops-panel" aria-labelledby="ctx-graph-result">
          <div className="kova-ops-head">
            <div>
              <h2 id="ctx-graph-result">Graph for <code>{result.target}</code></h2>
              <p className="ops-hint">Depth {maxDepth} · only files inside the repository root are shown.</p>
            </div>
            <span className="kova-ops-badge" data-state="ok">Resolved</span>
          </div>
          <div className="ctx-result-grid">
            <PathList
              title="Direct imports"
              hint="Files this target imports"
              items={result.imports}
              emptyTitle="No direct imports"
              emptyDescription="No local import edges were found from this file."
            />
            <PathList
              title="Imported by"
              hint="Reverse callers"
              items={result.importedBy}
              emptyTitle="No reverse callers"
              emptyDescription="No local files import this target."
            />
          </div>
          <PathList
            title="Transitive neighbors"
            hint={`Bounded graph neighbors up to depth ${maxDepth}`}
            items={result.transitive}
            emptyTitle="No transitive neighbors"
            emptyDescription="No additional neighbors were found within the selected depth."
          />
        </section>
      )}
    </div>
  );
}

function OutlinePanel() {
  const [repoCwd, setRepoCwd] = useState('');
  const [path, setPath] = useState('');
  const [result, setResult] = useState<OutlineResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const gate = useRef(createRequestGate());

  useEffect(() => () => { gate.current.invalidate(); }, []);

  async function analyze() {
    if (loading) return;
    let cleanPath: string;
    let cleanRepo: string | null;
    try {
      cleanPath = validateRelativePath(path);
      cleanRepo = validateRepoCwd(repoCwd);
    } catch (reason) {
      setFormError(sanitizeContextError(reason));
      return;
    }
    const token = gate.current.next();
    setLoading(true);
    setError('');
    setFormError('');
    setResult(null);
    try {
      const raw = await invoke<unknown>('ox_outline', { path: cleanPath, repoCwd: cleanRepo });
      if (!gate.current.isCurrent(token)) return;
      setResult(parseOutline(raw));
    } catch (reason) {
      if (!gate.current.isCurrent(token)) return;
      setError(sanitizeContextError(reason));
    } finally {
      if (gate.current.isCurrent(token)) setLoading(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void analyze();
  }

  function updateField(setter: (value: string) => void, value: string) {
    setter(value);
    setFormError('');
    setError('');
    setResult(null);
  }

  const signatures = result ? outlineLines(result.outline) : [];

  return (
    <div className="ctx-panel">
      <form className="kova-ops-panel ctx-form" onSubmit={submit} noValidate>
        <div className="kova-ops-head">
          <div>
            <h2>Structural outline</h2>
            <p className="ops-hint">Show line-numbered signatures and headings with function bodies collapsed. Read-only.</p>
          </div>
        </div>
        <div className="ctx-fields">
          <div className="kova-ops-field ctx-field--wide">
            <label htmlFor="ctx-outline-path">Target file path (relative)</label>
            <input
              id="ctx-outline-path"
              value={path}
              disabled={loading}
              onChange={(event) => updateField(setPath, event.target.value)}
              placeholder="src-tauri/src/context.rs"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={Boolean(formError)}
              aria-describedby={formError ? 'ctx-outline-error' : undefined}
            />
          </div>
          <div className="kova-ops-field">
            <label htmlFor="ctx-outline-repo">Repository root (optional)</label>
            <input
              id="ctx-outline-repo"
              value={repoCwd}
              disabled={loading}
              onChange={(event) => updateField(setRepoCwd, event.target.value)}
              placeholder="Backend working directory"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        </div>
        <div className="kova-ops-row">
          <button type="submit" className="ops-btn ctx-primary" disabled={loading || !path.trim()}>
            <Icon name="file-text" size={15} />
            {loading ? 'Extracting…' : 'Extract outline'}
          </button>
          <span className="ops-hint">Only relative paths inside the repository root are accepted.</span>
        </div>
        <div id="ctx-outline-error"><FormError message={formError} /></div>
      </form>

      {loading && <LoadingSkeleton label="Extracting signatures and headings…" count={4} variant="row" />}
      <ContextError message={error} onRetry={() => void analyze()} busy={loading} />

      {result && (
        <section className="kova-ops-panel" aria-labelledby="ctx-outline-result">
          <div className="kova-ops-head">
            <div>
              <h2 id="ctx-outline-result">Outline for <code>{result.path}</code></h2>
              <p className="ops-hint">Line-numbered signatures and headings from the local file.</p>
            </div>
            <span className="ctx-savings-badge" title={`savedPct: ${result.savedPct}`}>{formatSavedPct(result.savedPct)}</span>
          </div>
          <div className="ctx-stats" aria-label="Outline statistics">
            <div><small>Total lines</small><strong>{result.totalLines}</strong></div>
            <div><small>Outline lines</small><strong>{result.outlineLines}</strong></div>
            <div><small>Original size</small><strong>{formatBytes(result.originalBytes)}</strong></div>
            <div><small>Outline size</small><strong>{formatBytes(result.outlineBytes)}</strong></div>
          </div>
          {signatures.length ? (
            <ul className="ctx-outline-list">
              {signatures.map((line, index) => <li key={`${index}-${line}`}><code>{line}</code></li>)}
            </ul>
          ) : (
            <EmptyState title="No outline entries found" description="No signatures or headings were detected in this file." />
          )}
        </section>
      )}
    </div>
  );
}

function SyntaxGatePanel() {
  const [content, setContent] = useState('');
  const [extension, setExtension] = useState('rs');
  const [result, setResult] = useState<SyntaxCheckResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const gate = useRef(createRequestGate());

  useEffect(() => () => { gate.current.invalidate(); }, []);

  async function analyze() {
    if (loading) return;
    let cleanContent: string;
    let cleanExtension: string;
    try {
      cleanContent = validateSyntaxContent(content);
      cleanExtension = normalizeExtension(extension);
    } catch (reason) {
      setFormError(sanitizeContextError(reason));
      return;
    }
    const token = gate.current.next();
    setLoading(true);
    setError('');
    setFormError('');
    setResult(null);
    try {
      const raw = await invoke<unknown>('ox_syntax_check', {
        content: cleanContent,
        extension: cleanExtension,
      });
      if (!gate.current.isCurrent(token)) return;
      setResult(parseSyntaxCheck(raw));
    } catch (reason) {
      if (!gate.current.isCurrent(token)) return;
      setError(sanitizeContextError(reason));
    } finally {
      if (gate.current.isCurrent(token)) setLoading(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void analyze();
  }

  const preview = previewSyntaxLines(content);
  const errorLines = result ? syntaxErrorLines(result) : new Set<number>();

  return (
    <div className="ctx-panel">
      <form className="kova-ops-panel ctx-form" onSubmit={submit} noValidate>
        <div className="kova-ops-head">
          <div>
            <h2>Pre-write syntax gate</h2>
            <p className="ops-hint">Check code before writing it to disk. Nothing is written or executed; this is a read-only syntax check.</p>
          </div>
        </div>
        <div className="kova-ops-field">
          <label htmlFor="ctx-syntax-content">Code content</label>
          <textarea
            id="ctx-syntax-content"
            className="ctx-code-input"
            value={content}
            disabled={loading}
            maxLength={CONTEXT_MAX_SYNTAX_CHARS}
            onChange={(event) => {
              setContent(event.target.value);
              setFormError('');
              setError('');
              setResult(null);
            }}
            placeholder={'Paste code to check…\nfn main() {\n    println!("hello");\n}'}
            spellCheck={false}
            aria-invalid={Boolean(formError)}
            aria-describedby={formError ? 'ctx-syntax-error' : undefined}
          />
        </div>
        <div className="kova-ops-row">
          <div className="kova-ops-field ctx-field--extension">
            <label htmlFor="ctx-syntax-extension">File extension</label>
            <select
              id="ctx-syntax-extension"
              value={extension}
              disabled={loading}
              onChange={(event) => {
                setExtension(event.target.value);
                setError('');
                setResult(null);
              }}
            >
              {EXTENSIONS.map((item) => <option key={item} value={item}>.{item}</option>)}
            </select>
          </div>
          <button type="submit" className="ops-btn ctx-primary" disabled={loading || !content.trim()}>
            <Icon name="check-square" size={15} />
            {loading ? 'Checking…' : 'Check syntax'}
          </button>
          <span className="ops-hint">Supports JSON strict parsing and balanced delimiter/string checks for Rust, TS/JS and Python.</span>
        </div>
        <div id="ctx-syntax-error"><FormError message={formError} /></div>
      </form>

      {loading && <LoadingSkeleton label="Checking syntax…" count={3} variant="row" />}
      <ContextError message={error} onRetry={() => void analyze()} busy={loading} />

      {result && (
        <section className="kova-ops-panel" aria-labelledby="ctx-syntax-result">
          <div className="kova-ops-head">
            <div>
              <h2 id="ctx-syntax-result">Syntax gate result for .{result.language}</h2>
              <p className="ops-hint">Line-numbered issues from the backend gate.</p>
            </div>
            <span className="kova-ops-badge" data-state={result.ok ? 'ok' : 'open'}>
              {result.ok ? 'Passed' : `${result.errors.length} issue${result.errors.length === 1 ? '' : 's'}`}
            </span>
          </div>
          {result.errors.length ? (
            <>
              <ul className="ctx-issue-list">
                {result.errors.map((issue, index) => (
                  <li key={`${issue.line}-${index}`}>
                    <span className="ctx-line-chip">Line {issue.line}</span>
                    <span>{issue.message}</span>
                  </li>
                ))}
              </ul>
              <div className="ctx-code" role="region" aria-label="Checked code with syntax issue lines highlighted" tabIndex={0}>
                {preview.lines.map((line, index) => {
                  const lineNumber = index + 1;
                  const isError = errorLines.has(lineNumber);
                  return (
                    <div key={lineNumber} className={`ctx-code-line ${isError ? 'is-error' : ''}`}>
                      <span className="ctx-line-no" aria-hidden="true">{lineNumber}</span>
                      <code>{line || ' '}</code>
                    </div>
                  );
                })}
              </div>
              {preview.truncated && <p className="ops-hint">Preview limited to the first {preview.lines.length} lines.</p>}
            </>
          ) : (
            <EmptyState title="No syntax issues found" description={`The pre-write gate passed for .${result.language}.`} />
          )}
        </section>
      )}
    </div>
  );
}

function FilesConfigPanel() {
  const [dir, setDir] = useState('');
  const [loadedDir, setLoadedDir] = useState('');
  const [entries, setEntries] = useState<DirEntryInfo[]>([]);
  const [totalEntries, setTotalEntries] = useState(0);
  const [selectedPath, setSelectedPath] = useState('');
  const [stat, setStat] = useState<StatInfo | null>(null);
  const [content, setContent] = useState('');
  const [originalContent, setOriginalContent] = useState('');
  const [listBusy, setListBusy] = useState(false);
  const [fileBusy, setFileBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [formError, setFormError] = useState('');
  const [configText, setConfigText] = useState('');
  const [configBusy, setConfigBusy] = useState(false);
  const [configError, setConfigError] = useState('');
  const [configNotice, setConfigNotice] = useState('');
  const dirGate = useRef(createRequestGate());
  const fileGate = useRef(createRequestGate());
  const configGate = useRef(createRequestGate());

  useEffect(() => () => {
    dirGate.current.invalidate();
    fileGate.current.invalidate();
    configGate.current.invalidate();
  }, []);

  async function loadDirectory(target: string) {
    if (listBusy) return;
    setFormError('');
    setError('');
    setNotice('');
    let cleanDir: string;
    try {
      cleanDir = validateFsPath(target, 'Directory path');
    } catch (reason) {
      setFormError(String(reason));
      return;
    }
    const token = dirGate.current.next();
    setListBusy(true);
    try {
      const raw = await invoke<unknown>('fs_list_dir', { dir: cleanDir });
      if (!dirGate.current.isCurrent(token)) return;
      const parsed = parseDirEntries(raw);
      const bounded = capList(parsed, FS_DIR_DISPLAY_LIMIT);
      setEntries(bounded.items);
      setTotalEntries(bounded.total);
      setLoadedDir(cleanDir);
      setDir(cleanDir);
      setNotice(`Loaded ${bounded.total} ${bounded.total === 1 ? 'entry' : 'entries'} from ${cleanDir}.`);
    } catch (reason) {
      if (!dirGate.current.isCurrent(token)) return;
      setEntries([]);
      setTotalEntries(0);
      setLoadedDir('');
      setError(`Could not list directory: ${String(reason)}`);
    } finally {
      if (dirGate.current.isCurrent(token)) setListBusy(false);
    }
  }

  async function openFile(target: string) {
    if (fileBusy) return;
    setFormError('');
    setError('');
    setNotice('');
    let cleanPath: string;
    try {
      cleanPath = validateFsPath(target, 'File path');
    } catch (reason) {
      setFormError(String(reason));
      return;
    }
    const token = fileGate.current.next();
    setFileBusy(true);
    try {
      const [rawContent, rawStat] = await Promise.all([
        invoke<unknown>('fs_read_text', { path: cleanPath }),
        invoke<unknown>('fs_stat', { path: cleanPath }),
      ]);
      if (!fileGate.current.isCurrent(token)) return;
      if (typeof rawContent !== 'string') throw new Error('The backend returned non-text file content.');
      setStat(parseStatInfo(rawStat));
      setSelectedPath(cleanPath);
      setContent(rawContent);
      setOriginalContent(rawContent);
      setNotice(`Opened ${cleanPath}.`);
    } catch (reason) {
      if (!fileGate.current.isCurrent(token)) return;
      setError(`Could not open file: ${String(reason)}`);
    } finally {
      if (fileGate.current.isCurrent(token)) setFileBusy(false);
    }
  }

  async function saveFile() {
    if (fileBusy || !selectedPath) return;
    setError('');
    setNotice('');
    let cleanContent: string;
    let cleanPath: string;
    try {
      cleanPath = validateFsPath(selectedPath, 'File path');
      cleanContent = validateFileWriteContent(content);
    } catch (reason) {
      setFormError(String(reason));
      return;
    }
    setFormError('');
    const token = fileGate.current.next();
    setFileBusy(true);
    try {
      await invoke('fs_write_text', { path: cleanPath, content: cleanContent });
      const rawStat = await invoke<unknown>('fs_stat', { path: cleanPath });
      if (!fileGate.current.isCurrent(token)) return;
      setStat(parseStatInfo(rawStat));
      setOriginalContent(cleanContent);
      setNotice(`Saved ${cleanPath} to disk.`);
    } catch (reason) {
      if (fileGate.current.isCurrent(token)) setError(`Could not save file: ${String(reason)}`);
    } finally {
      if (fileGate.current.isCurrent(token)) setFileBusy(false);
    }
  }

  async function loadConfig() {
    if (configBusy) return;
    setConfigError('');
    setConfigNotice('');
    const token = configGate.current.next();
    setConfigBusy(true);
    try {
      const raw = await invoke<unknown>('config_read');
      if (!configGate.current.isCurrent(token)) return;
      setConfigText(stringifyConfig(parseConfigObject(raw)));
      setConfigNotice('Loaded config.json.');
    } catch (reason) {
      if (configGate.current.isCurrent(token)) setConfigError(`Could not read config: ${String(reason)}`);
    } finally {
      if (configGate.current.isCurrent(token)) setConfigBusy(false);
    }
  }

  async function saveConfig(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (configBusy) return;
    setConfigError('');
    setConfigNotice('');
    let patch: Record<string, unknown>;
    try {
      patch = validateConfigPatchText(configText);
    } catch (reason) {
      setConfigError(String(reason));
      return;
    }
    const token = configGate.current.next();
    setConfigBusy(true);
    try {
      const raw = await invoke<unknown>('config_write', { patch });
      if (!configGate.current.isCurrent(token)) return;
      setConfigText(stringifyConfig(parseConfigObject(raw)));
      setConfigNotice('Config patch merged and audited. Typed settings must be changed in Workspace settings.');
    } catch (reason) {
      if (configGate.current.isCurrent(token)) setConfigError(`Could not write config: ${String(reason)}`);
    } finally {
      if (configGate.current.isCurrent(token)) setConfigBusy(false);
    }
  }

  const dirty = content !== originalContent;

  return <div className="ctx-panel">
    <section className="kova-ops-panel" aria-labelledby="ctx-files-heading">
      <div className="kova-ops-head">
        <div>
          <h2 id="ctx-files-heading">File browser &amp; editor</h2>
          <p className="ops-hint">Read and write local files through the Rust filesystem IPC. Paths use your OS permissions; there is no sandbox.</p>
        </div>
      </div>
      <form className="settings-form" onSubmit={event => { event.preventDefault(); void loadDirectory(dir); }} noValidate>
        <label>Directory path <input value={dir} maxLength={1024} disabled={listBusy} onChange={event => { setDir(event.target.value); setFormError(''); }} placeholder="~/project/src" autoComplete="off" spellCheck={false} /></label>
        <button type="submit" className="ops-btn ctx-primary" disabled={listBusy || !dir.trim()}>{listBusy ? 'Loading…' : 'Load directory'}</button>
      </form>
      <FormError message={formError} />
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {loadedDir && <p className="ops-hint">Showing {entries.length} of {totalEntries} entries in <code>{loadedDir}</code>. Folders first; “..” navigation is blocked.</p>}
      {totalEntries > entries.length && <p className="ops-hint">Only the first {entries.length} entries are listed; narrow the directory to see the rest.</p>}
      {entries.length ? <ul className="ctx-path-list" aria-label={`Entries in ${loadedDir}`}>
        {entries.map(entry => <li key={entry.path}>
          <button type="button" onClick={() => { if (entry.isDir) void loadDirectory(entry.path); else void openFile(entry.path); }} disabled={listBusy || fileBusy}>
            <Icon name={entry.isDir ? 'folder' : 'file-text'} size={14} />
            {entry.isDir ? 'Open folder' : 'Open file'}: {entry.name}{!entry.isDir && ` · ${formatBytes(entry.size)}`}
          </button>
        </li>)}
      </ul> : loadedDir && <p className="ops-hint">This directory has no entries.</p>}
    </section>

    <section className="kova-ops-panel" aria-labelledby="ctx-editor-heading">
      <div className="kova-ops-head">
        <div>
          <h2 id="ctx-editor-heading">Text file editor</h2>
          <p className="ops-hint">Writes happen only when you choose Save. Files over 10 MB are rejected; symlink targets are refused by the backend.</p>
        </div>
      </div>
      <div className="settings-form">
        <label>Selected file <input value={selectedPath} readOnly placeholder="Choose a file from the listing above" /></label>
        {stat && <span className="ops-hint">{stat.isFile ? 'File' : stat.isDir ? 'Directory' : 'Entry'} · {formatBytes(stat.size)} · {stat.exists ? 'exists' : 'missing'}</span>}
      </div>
      <label htmlFor="ctx-file-content">File content</label>
      <textarea id="ctx-file-content" rows={14} value={content} disabled={fileBusy || !selectedPath} spellCheck={false} onChange={event => { setContent(event.target.value); setError(''); setNotice(''); }} />
      <div className="kova-ops-row">
        <button type="button" className="ops-btn ctx-primary" onClick={() => void saveFile()} disabled={fileBusy || !selectedPath || !dirty}>{fileBusy ? 'Saving…' : 'Save file'}</button>
        {dirty && <span className="ops-hint">Unsaved changes · {formatBytes(new TextEncoder().encode(content).length)}</span>}
        {!dirty && selectedPath && <span className="ops-hint">No unsaved changes.</span>}
      </div>
    </section>

    <section className="kova-ops-panel" aria-labelledby="ctx-config-heading">
      <div className="kova-ops-head">
        <div>
          <h2 id="ctx-config-heading">Core config (config.json)</h2>
          <p className="ops-hint">Read and deep-merge non-settings top-level keys through <code>config_write</code>. Writes are audited; credential-shaped keys and values are refused, and typed settings must be changed in Workspace settings.</p>
        </div>
      </div>
      <form onSubmit={saveConfig} noValidate>
        <label htmlFor="ctx-config-text">Config JSON patch</label>
        <textarea id="ctx-config-text" rows={12} value={configText} disabled={configBusy} spellCheck={false} placeholder={'{\n  "ui": { "density": "compact" }\n}'} onChange={event => { setConfigText(event.target.value); setConfigError(''); setConfigNotice(''); }} />
        <div className="kova-ops-row">
          <button type="button" className="ops-btn" disabled={configBusy} onClick={() => void loadConfig()}>{configBusy ? 'Working…' : 'Load config'}</button>
          <button type="submit" className="ops-btn ctx-primary" disabled={configBusy || !configText.trim()}>Save config patch</button>
        </div>
      </form>
      {configError && <p role="alert">{configError}</p>}
      {configNotice && <p role="status">{configNotice}</p>}
    </section>
  </div>;
}

export default function ContextExplorer() {
  const available = isTauri();
  const [tab, setTab] = useState<TabId>('graph');
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  function onTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const current = TABS.findIndex((item) => item.id === tab);
    let next = current;
    if (event.key === 'ArrowRight') next = (current + 1) % TABS.length;
    else if (event.key === 'ArrowLeft') next = (current - 1 + TABS.length) % TABS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = TABS.length - 1;
    else return;
    event.preventDefault();
    const target = TABS[next];
    setTab(target.id);
    tabRefs.current[next]?.focus();
  }

  return (
    <main className="kova-diagnostics kova-ops ops-v1 context-explorer">
      <header>
        <div>
          <span className="ops-eyebrow">Work · Local context</span>
          <h1>Context explorer</h1>
          <p>Inspect repository structure, syntax, project context and compiler diagnostics.</p>
        </div>
        <span className="kova-ops-badge">{tab === 'diagnostics' ? 'Local workspace' : tab === 'files' ? 'Local files · explicit writes' : 'Read-only · local files'}</span>
      </header>

      {!available ? (
        <p role="status" className="ops-notice">Open the Tauri desktop app to explore repository context through Rust IPC.</p>
      ) : (
        <>
          <div className="ctx-tabs" role="tablist" aria-label="Context explorer views" onKeyDown={onTabKeyDown}>
            {TABS.map((item, index) => {
              const selected = tab === item.id;
              return (
                <button
                  key={item.id}
                  ref={(element) => { tabRefs.current[index] = element; }}
                  id={`ctx-tab-${item.id}`}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-controls={`ctx-panel-${item.id}`}
                  tabIndex={selected ? 0 : -1}
                  className={`ctx-tab ${selected ? 'is-active' : ''}`}
                  onClick={() => setTab(item.id)}
                >
                  <Icon name={item.icon} size={16} />
                  {item.label}
                </button>
              );
            })}
          </div>
          <div
            id={`ctx-panel-${tab}`}
            role="tabpanel"
            aria-labelledby={`ctx-tab-${tab}`}
          >
            {tab === 'graph' && <DependencyGraphPanel />}
            {tab === 'outline' && <OutlinePanel />}
            {tab === 'syntax' && <SyntaxGatePanel />}
            {tab === 'preview' && <ContextPreviewPanel />}
            {tab === 'diagnostics' && <LspDiagnosticsPanel />}
            {tab === 'files' && <FilesConfigPanel />}
          </div>
        </>
      )}
    </main>
  );
}
