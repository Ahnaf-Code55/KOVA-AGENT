import { useState, type ReactNode } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { parseKovaUiSpec, parseMarkdownBlocks } from './outputLogic.ts';
import { KovaUiCard } from './KovaUiCard';

export { parseMarkdownBlocks, type MdBlock } from './outputLogic.ts';

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function openSafeLink(url: string) {
  if (!isSafeHttpUrl(url)) return;
  if (isTauri()) {
    void invoke('shell_open_url', { url }).catch(() => {});
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRe = /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|\[[^\]\n]+\]\([^)\s]+\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > last) {
      nodes.push(text.slice(last, match.index));
    }
    const tok = match[0];
    const key = `${keyPrefix}-${idx++}`;
    if (tok.startsWith('`') && tok.endsWith('`')) {
      nodes.push(<code key={key} className="kova-md-inline-code">{tok.slice(1, -1)}</code>);
    } else if (
      (tok.startsWith('**') && tok.endsWith('**')) ||
      (tok.startsWith('__') && tok.endsWith('__'))
    ) {
      nodes.push(<strong key={key}>{renderInline(tok.slice(2, -2), key)}</strong>);
    } else if (tok.startsWith('*') && tok.endsWith('*')) {
      nodes.push(<em key={key}>{renderInline(tok.slice(1, -1), key)}</em>);
    } else {
      const linkMatch = tok.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
      if (linkMatch && isSafeHttpUrl(linkMatch[2])) {
        const href = linkMatch[2];
        nodes.push(
          <a
            key={key}
            className="kova-md-link"
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={e => {
              if (isTauri()) {
                e.preventDefault();
                openSafeLink(href);
              }
            }}
          >
            {linkMatch[1]}
          </a>,
        );
      } else {
        nodes.push(tok);
      }
    }
    last = match.index + tok.length;
  }

  if (last < text.length) {
    nodes.push(text.slice(last));
  }
  return nodes;
}

function CodeBlock({
  lang,
  code,
  onOpenCanvas,
}: {
  lang: string;
  code: string;
  onOpenCanvas?: (title: string, language: string, content: string) => void;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    try {
      void navigator.clipboard?.writeText(code);
    } catch {
      // ignore clipboard errors in restricted environments
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className="kova-md-code">
      <div className="kova-md-code-head">
        <span className="kova-md-code-lang">{lang || 'code'}</span>
        <div className="kova-md-code-actions">
          {onOpenCanvas && (
            <button
              type="button"
              className="kova-md-code-copy"
              onClick={() => onOpenCanvas(lang ? `${lang.toUpperCase()} snippet` : 'Code snippet', lang || 'code', code)}
            >
              Canvas
            </button>
          )}
          <button type="button" className="kova-md-code-copy" onClick={handleCopy}>
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      </div>
      <pre className="kova-md-code-pre"><code>{code}</code></pre>
    </div>
  );
}

export function MarkdownOutput({
  text,
  onPrompt,
  onOpenCanvas,
}: {
  text: string;
  onPrompt?: (prompt: string) => void;
  onOpenCanvas?: (title: string, language: string, content: string) => void;
}) {
  const blocks = parseMarkdownBlocks(text);

  return (
    <div className="kova-md">
      {blocks.map((block, idx) => {
        const k = `b-${idx}`;
        if (block.kind === 'heading') {
          if (block.level === 1) return <h2 key={k} className="kova-md-h1">{renderInline(block.text, k)}</h2>;
          if (block.level === 2) return <h3 key={k} className="kova-md-h2">{renderInline(block.text, k)}</h3>;
          return <h4 key={k} className="kova-md-h3">{renderInline(block.text, k)}</h4>;
        }
        if (block.kind === 'code') {
          if (block.lang.toLowerCase() === 'kova-ui') {
            const spec = parseKovaUiSpec(block.code);
            if (spec) {
              return (
                <KovaUiCard
                  key={k}
                  spec={spec}
                  onPrompt={onPrompt}
                  onOpenCanvas={onOpenCanvas}
                />
              );
            }
          }
          return <CodeBlock key={k} lang={block.lang} code={block.code} onOpenCanvas={onOpenCanvas} />;
        }
        if (block.kind === 'table') {
          return (
            <div key={k} className="kova-md-table-wrap">
              <table className="kova-md-table">
                <thead>
                  <tr>
                    {block.headers.map((h, hi) => <th key={`${k}-h-${hi}`}>{renderInline(h, `${k}-h-${hi}`)}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, ri) => (
                    <tr key={`${k}-r-${ri}`}>
                      {block.headers.map((_, ci) => (
                        <td key={`${k}-r-${ri}-${ci}`}>{renderInline(row[ci] ?? '', `${k}-r-${ri}-${ci}`)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        if (block.kind === 'ul') {
          return (
            <ul key={k} className="kova-md-list">
              {block.items.map((item, ii) => (
                <li key={`${k}-${ii}`}>{renderInline(item, `${k}-${ii}`)}</li>
              ))}
            </ul>
          );
        }
        if (block.kind === 'ol') {
          return (
            <ol key={k} className="kova-md-list kova-md-list-ol">
              {block.items.map((item, ii) => (
                <li key={`${k}-${ii}`}>{renderInline(item, `${k}-${ii}`)}</li>
              ))}
            </ol>
          );
        }
        if (block.kind === 'quote') {
          return <blockquote key={k} className="kova-md-quote">{renderInline(block.text, k)}</blockquote>;
        }
        if (block.kind === 'hr') {
          return <hr key={k} className="kova-md-hr" />;
        }
        return (
          <p key={k} className="kova-md-p">
            {block.text.split('\n').map((line, li, arr) => (
              <span key={`${k}-${li}`}>
                {renderInline(line, `${k}-${li}`)}
                {li < arr.length - 1 && <br />}
              </span>
            ))}
          </p>
        );
      })}
    </div>
  );
}
