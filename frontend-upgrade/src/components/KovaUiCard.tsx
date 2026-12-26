import { useMemo, useState } from 'react';
import type { KovaUiSpec } from './outputLogic.ts';

export function KovaUiCard({
  spec,
  onPrompt,
  onOpenCanvas,
}: {
  spec: KovaUiSpec;
  onPrompt?: (prompt: string) => void;
  onOpenCanvas?: (title: string, language: string, content: string) => void;
}) {
  if (spec.type === 'choices') {
    return (
      <div className="kova-ui-card" role="group" aria-label={spec.title || 'Options'}>
        {spec.title && <div className="kova-ui-title">{spec.title}</div>}
        <div className="kova-ui-choices">
          {spec.items.map((item, idx) => (
            <button
              key={idx}
              type="button"
              className="kova-ui-choice"
              onClick={() => onPrompt?.(item.prompt)}
            >
              <span className="kova-ui-choice-label">{item.label}</span>
              {item.description && <span className="kova-ui-choice-desc">{item.description}</span>}
            </button>
          ))}
        </div>
      </div>
    );
  }

  if (spec.type === 'checklist') {
    return <ChecklistCard title={spec.title} items={spec.items} />;
  }

  if (spec.type === 'table') {
    return <SortableTableCard title={spec.title} columns={spec.columns} rows={spec.rows} />;
  }

  if (spec.type === 'chart') {
    return <BarChartCard title={spec.title} unit={spec.unit} bars={spec.bars} />;
  }

  if (spec.type === 'form') {
    return <MiniFormCard spec={spec} onPrompt={onPrompt} />;
  }

  return (
    <div className="kova-ui-card kova-ui-canvas-card">
      <div className="kova-ui-canvas-info">
        <span className="kova-ui-title">{spec.title}</span>
        <span className="kova-ui-meta">
          {spec.language || 'markdown'} · {spec.content.split('\n').length} lines
        </span>
      </div>
      <button
        type="button"
        className="kova-ui-btn"
        onClick={() => onOpenCanvas?.(spec.title, spec.language || 'markdown', spec.content)}
      >
        Open in Canvas ›
      </button>
    </div>
  );
}

function ChecklistCard({ title, items }: { title?: string; items: { label: string; done?: boolean }[] }) {
  const [checked, setChecked] = useState<boolean[]>(() => items.map(it => Boolean(it.done)));
  const doneCount = checked.filter(Boolean).length;

  return (
    <div className="kova-ui-card">
      <div className="kova-ui-head">
        <span className="kova-ui-title">{title || 'Checklist'}</span>
        <span className="kova-ui-meta">{doneCount} / {items.length}</span>
      </div>
      <div className="kova-ui-checklist">
        {items.map((item, idx) => (
          <label key={idx} className="kova-ui-check-row" data-done={checked[idx] ? 'true' : undefined}>
            <input
              type="checkbox"
              checked={checked[idx]}
              onChange={() => setChecked(prev => prev.map((v, i) => (i === idx ? !v : v)))}
            />
            <span>{item.label}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

function SortableTableCard({
  title,
  columns,
  rows,
}: {
  title?: string;
  columns: string[];
  rows: (string | number)[][];
}) {
  const [sortCol, setSortCol] = useState<number | null>(null);
  const [sortAsc, setSortAsc] = useState(true);

  const sortedRows = useMemo(() => {
    if (sortCol === null) return rows;
    return [...rows].sort((a, b) => {
      const av = a[sortCol] ?? '';
      const bv = b[sortCol] ?? '';
      if (typeof av === 'number' && typeof bv === 'number') {
        return sortAsc ? av - bv : bv - av;
      }
      return sortAsc
        ? String(av).localeCompare(String(bv), undefined, { numeric: true })
        : String(bv).localeCompare(String(av), undefined, { numeric: true });
    });
  }, [rows, sortCol, sortAsc]);

  function toggleSort(idx: number) {
    if (sortCol === idx) setSortAsc(prev => !prev);
    else {
      setSortCol(idx);
      setSortAsc(true);
    }
  }

  return (
    <div className="kova-ui-card">
      {title && <div className="kova-ui-title">{title}</div>}
      <div className="kova-md-table-wrap">
        <table className="kova-md-table">
          <thead>
            <tr>
              {columns.map((col, idx) => (
                <th key={idx}>
                  <button type="button" className="kova-ui-sort-btn" onClick={() => toggleSort(idx)}>
                    {col} {sortCol === idx ? (sortAsc ? '↑' : '↓') : ''}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sortedRows.map((row, ri) => (
              <tr key={ri}>
                {columns.map((_, ci) => <td key={ci}>{String(row[ci] ?? '')}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function BarChartCard({
  title,
  unit,
  bars,
}: {
  title?: string;
  unit?: string;
  bars: { label: string; value: number }[];
}) {
  const maxVal = Math.max(...bars.map(b => b.value), 1);

  return (
    <div className="kova-ui-card">
      {title && <div className="kova-ui-title">{title}</div>}
      <div className="kova-ui-bars">
        {bars.map((bar, idx) => {
          const pct = Math.max(2, Math.round((bar.value / maxVal) * 100));
          return (
            <div key={idx} className="kova-ui-bar-row">
              <span className="kova-ui-bar-label">{bar.label}</span>
              <span className="kova-ui-bar-track">
                <span className="kova-ui-bar-fill" style={{ width: `${pct}%` }} />
              </span>
              <span className="kova-ui-bar-val">
                {bar.value}{unit ? ` ${unit}` : ''}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function MiniFormCard({
  spec,
  onPrompt,
}: {
  spec: Extract<KovaUiSpec, { type: 'form' }>;
  onPrompt?: (prompt: string) => void;
}) {
  const [values, setValues] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const f of spec.fields) {
      init[f.name] = f.type === 'select' && f.options?.[0] ? f.options[0] : '';
    }
    return init;
  });

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const parts = spec.fields.map(f => `${f.label}: ${values[f.name]?.trim() || '(blank)'}`);
    const prefix = spec.title ? `${spec.title} — ` : '';
    onPrompt?.(`${prefix}${parts.join(', ')}`);
  }

  return (
    <form className="kova-ui-card kova-ui-form" onSubmit={handleSubmit}>
      {spec.title && <div className="kova-ui-title">{spec.title}</div>}
      <div className="kova-ui-fields">
        {spec.fields.map(f => (
          <label key={f.name} className="kova-ui-field">
            <span>{f.label}</span>
            {f.type === 'select' && f.options?.length ? (
              <select
                value={values[f.name] ?? ''}
                onChange={e => setValues(prev => ({ ...prev, [f.name]: e.target.value }))}
              >
                {f.options.map(opt => <option key={opt} value={opt}>{opt}</option>)}
              </select>
            ) : (
              <input
                type="text"
                placeholder={f.placeholder || ''}
                value={values[f.name] ?? ''}
                onChange={e => setValues(prev => ({ ...prev, [f.name]: e.target.value }))}
              />
            )}
          </label>
        ))}
      </div>
      <div className="kova-ui-form-actions">
        <button type="submit" className="kova-ui-btn">{spec.submitLabel || 'Send'}</button>
      </div>
    </form>
  );
}
