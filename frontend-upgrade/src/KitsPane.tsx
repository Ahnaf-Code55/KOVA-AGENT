import { useRef, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import {
  buildKitDownloadFilename,
  formatJsonKit,
  kitKindLabel,
  parseCsvRows,
  parseMarkdownBlocks,
  svgDataUri,
  type KitItem,
  type KitKind,
} from './kits';
import { computeLineDiff } from './components/outputLogic';
import { BlurFade } from './components/BlurFade';
import { NumberTicker } from './components/NumberTicker';
import './kits.css';

function renderKitPreview(kit: KitItem, available: boolean, onDownload: () => void) {
  if (kit.kind === 'markdown') {
    const blocks = parseMarkdownBlocks(kit.content);
    return (
      <article className="kits-md">
        {blocks.map((b, i) => {
          if (b.type === 'hr') return <hr key={i} />;
          if (b.type === 'quote') return <blockquote key={i}>{b.text}</blockquote>;
          if (b.type === 'ul') return <ul key={i}>{b.items.map((it, j) => <li key={j}>{it}</li>)}</ul>;
          if (b.type === 'h') {
            if (b.level === 1) return <h1 key={i}>{b.text}</h1>;
            if (b.level === 2) return <h2 key={i}>{b.text}</h2>;
            return <h3 key={i}>{b.text}</h3>;
          }
          return <p key={i}>{b.text}</p>;
        })}
      </article>
    );
  }
  if (kit.kind === 'csv') {
    const { headers, rows } = parseCsvRows(kit.content);
    if (!headers.length) return <pre className="kits-code">{kit.content}</pre>;
    return (
      <div className="kits-table-wrap">
        <table className="kits-table">
          <thead>
            <tr>{headers.map((h, i) => <th key={i}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r, ri) => (
              <tr key={ri}>{headers.map((_, ci) => <td key={ci}>{r[ci] ?? ''}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (kit.kind === 'json') {
    const res = formatJsonKit(kit.content);
    return (
      <>
        {!res.ok && <p className="kits-html-note">Invalid JSON: {res.error}</p>}
        <pre className="kits-code">{res.ok ? res.formatted : kit.content}</pre>
      </>
    );
  }
  if (kit.kind === 'svg') {
    const uri = svgDataUri(kit.content);
    if (!uri) {
      return (
        <>
          <p className="kits-html-note">SVG preview disabled (contains script/foreignObject or invalid root). Showing source.</p>
          <pre className="kits-code">{kit.content}</pre>
        </>
      );
    }
    return (
      <div className="kits-svg-wrap">
        <img src={uri} alt={kit.title} />
      </div>
    );
  }
  if (kit.kind === 'html') {
    if (available) {
      return (
        <>
          <div className="kits-html-note">
            <span>Desktop CSP isolates embedded HTML frames. Download to open in your browser or inspect source below.</span>
            <button type="button" className="kwb-btn" onClick={onDownload}>Download .html</button>
          </div>
          <pre className="kits-code">{kit.content}</pre>
        </>
      );
    }
    return (
      <iframe
        className="kits-frame"
        title={kit.title}
        sandbox=""
        srcDoc={kit.content}
        referrerPolicy="no-referrer"
      />
    );
  }
  return <pre className="kits-code">{kit.content}</pre>;
}

function downloadKit(kit: KitItem) {
  const blob = new Blob([kit.content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = buildKitDownloadFilename(kit);
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function KitsPane({
  kits,
  activeKitId,
  onSelectKit,
  onCreateKit,
  onUpdateKit,
  onDeleteKit,
}: {
  kits: KitItem[];
  activeKitId: string | null;
  onSelectKit: (id: string | null) => void;
  onCreateKit: (kind: KitKind) => void;
  onUpdateKit: (id: string, patch: { title?: string; content?: string }) => void;
  onDeleteKit: (id: string) => void;
}) {
  const available = isTauri();
  const [viewMode, setViewMode] = useState<'preview' | 'code' | 'diff'>('preview');
  const [copied, setCopied] = useState(false);
  const baselinesRef = useRef<Record<string, string>>({});

  const active = activeKitId ? kits.find(k => k.id === activeKitId) ?? null : null;
  if (active && !(active.id in baselinesRef.current)) {
    baselinesRef.current[active.id] = active.content;
  }
  const diffLines = active && viewMode === 'diff'
    ? computeLineDiff(baselinesRef.current[active.id] ?? active.content, active.content)
    : [];
  const diffChanges = diffLines.filter(l => l.kind !== 'same').length;

  function copyContent(text: string) {
    void navigator.clipboard?.writeText(text);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  }

  if (!active) {
    return (
      <div className="kits-pane" aria-label="Kits library">
        <div className="kits-new-bar">
          <div className="kits-title-wrap">
            <span className="kits-title">Kits</span>
            <span className="kits-meta"><NumberTicker value={kits.length} /> saved · Docs, code, SVG, CSV, JSON &amp; HTML</span>
          </div>
          <div className="kits-bar-right">
            <button type="button" className="kwb-btn" onClick={() => onCreateKit('markdown')}>+ Note</button>
            <button type="button" className="kwb-btn" onClick={() => onCreateKit('code')}>+ Code</button>
          </div>
        </div>
        {kits.length === 0 ? (
          <div className="kwb-empty">
            <strong>No Kits yet</strong>
            <span>Ask Kova Work to write a doc, SVG, CSV table, HTML snippet, or module — it opens right here as a live Kit.</span>
            <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
              <button type="button" className="kwb-btn" onClick={() => onCreateKit('markdown')}>New Markdown Kit</button>
              <button type="button" className="kwb-btn" onClick={() => onCreateKit('svg')}>New SVG Kit</button>
            </div>
          </div>
        ) : (
          <div className="kits-list">
            {kits.map(item => (
              <div key={item.id} className="kits-list-row">
                <button type="button" className="kits-list-open" onClick={() => { setViewMode('preview'); onSelectKit(item.id); }}>
                  <span className="kits-kind-pill">{kitKindLabel(item.kind, item.language)}</span>
                  <span className="kits-row-copy">
                    <span className="kits-row-title">{item.title}</span>
                    <span className="kits-row-sub">
                      v{item.version} · {item.content.split('\n').length} lines
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  className="kwb-icon-btn"
                  aria-label={`Delete ${item.title}`}
                  title="Delete Kit"
                  onClick={() => onDeleteKit(item.id)}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  const lines = active.content.split('\n').length;

  return (
    <div className="kits-pane" aria-label={`Kit: ${active.title}`}>
      <div className="kits-bar">
        <div className="kits-bar-left">
          <button
            type="button"
            className="kwb-icon-btn"
            aria-label="Back to all Kits"
            title="All Kits"
            onClick={() => onSelectKit(null)}
          >
            ‹
          </button>
          <div className="kits-title-wrap">
            <span className="kits-title" title={active.title}>{active.title}</span>
            <span className="kits-meta">{kitKindLabel(active.kind, active.language)} · v{active.version} · {lines} lines</span>
          </div>
        </div>
        <div className="kits-bar-right">
          <div className="kits-seg" role="group" aria-label="Kit view mode">
            <button type="button" className="kits-seg-btn" aria-pressed={viewMode === 'preview'} onClick={() => setViewMode('preview')}>
              Preview
            </button>
            <button type="button" className="kits-seg-btn" aria-pressed={viewMode === 'code'} onClick={() => setViewMode('code')}>
              Edit
            </button>
            <button type="button" className="kits-seg-btn" aria-pressed={viewMode === 'diff'} onClick={() => setViewMode('diff')}>
              Diff
            </button>
          </div>
          <button type="button" className="kwb-btn" onClick={() => copyContent(active.content)}>
            {copied ? 'Copied' : 'Copy'}
          </button>
          <button type="button" className="kwb-btn" onClick={() => downloadKit(active)}>
            Save
          </button>
        </div>
      </div>
      <BlurFade key={active.id} className="kits-body" duration={0.18} offset={4} blur="1.5px">
        {viewMode === 'code' ? (
          <textarea
            className="kits-editor"
            aria-label="Edit Kit content"
            spellCheck={false}
            value={active.content}
            onChange={e => onUpdateKit(active.id, { content: e.target.value })}
          />
        ) : viewMode === 'diff' ? (
          <div className="kits-diff" aria-label="Canvas diff">
            {diffChanges === 0 ? (
              <p className="kits-html-note">No edits yet — switch to Edit to change this Kit and see live line diffs here.</p>
            ) : (
              diffLines.map((line, idx) => (
                <div key={idx} className="kits-diff-line" data-kind={line.kind}>
                  <span className="kits-diff-sig">{line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '}</span>
                  <span>{line.text || ' '}</span>
                </div>
              ))
            )}
          </div>
        ) : (
          renderKitPreview(active, available, () => downloadKit(active))
        )}
      </BlurFade>
    </div>
  );
}
