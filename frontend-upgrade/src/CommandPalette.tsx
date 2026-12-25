import React, { useEffect, useRef, useState } from 'react';
import './palette.css';
import { filterPalettePages, nextPaletteIndex } from './paletteNavigation';
import { Icon, type WorkIconName } from './screens/work-icons';

type Props = {
  sections: string[];
  onNavigate: (section: string) => void;
  open: boolean;
  onClose: () => void;
};

const PAGE_ICONS: Record<string, WorkIconName> = {
  'KOVA Agent': 'home',
  Report: 'file-text',
  'Relay chat': 'message',
  Agents: 'users',
  'Webhook server': 'external',
  Governor: 'shield',
  Evals: 'flask',
  'Audit log': 'file-text',
  'Context explorer': 'layers',
  'AI Team': 'sparkle',
  Tasks: 'check-square',
  Meetings: 'calendar',
  People: 'users',
  'Live dashboard': 'activity',
  Diagnostics: 'database',
  'Workspace settings': 'gear',
  Checkpoints: 'branch',
  Vault: 'wallet',
};

export default function CommandPalette({ sections, onNavigate, open, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const results = filterPalettePages(sections, query);

  useEffect(() => {
    if (!open || !dialog.current) return;
    setQuery('');
    setIndex(0);
    const modal = dialog.current;
    const previous = document.activeElement;
    modal.showModal();
    input.current?.focus();
    return () => {
      modal.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [open]);

  useEffect(() => {
    if (open) dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [index, query, open]);

  if (!open) return null;
  const select = (section: string) => {
    onNavigate(section);
    onClose();
  };
  return <dialog ref={dialog} className="palette" aria-labelledby="palette-title"
    onCancel={e => { e.preventDefault(); onClose(); }}
    onClick={e => {
      if (e.target !== e.currentTarget) return;
      const bounds = e.currentTarget.getBoundingClientRect();
      if (e.clientX < bounds.left || e.clientX > bounds.right || e.clientY < bounds.top || e.clientY > bounds.bottom) onClose();
    }}>
    <div className="palette-head">
      <span className="palette-mark" aria-hidden="true"><Icon name="search" size={18} /></span>
      <h2 id="palette-title">Command palette</h2>
      <kbd>Esc</kbd>
    </div>
    <input ref={input} className="palette-input" value={query} placeholder="Jump to a view…" aria-label="Search pages"
      role="combobox" aria-expanded="true" aria-controls="palette-results" aria-autocomplete="list"
      aria-activedescendant={results[index] ? `palette-option-${index}` : undefined}
      onChange={e => { setQuery(e.target.value); setIndex(0); }}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing || !results.length) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          setIndex(i => nextPaletteIndex(i, e.key === 'ArrowDown' ? 1 : -1, results.length));
        } else if (e.key === 'Enter' && results[index]) {
          e.preventDefault();
          select(results[index]);
        }
      }} />
    <div id="palette-results" className="palette-results" role="listbox" aria-label="Pages">
      {results.map((section, i) => <div key={section} id={`palette-option-${i}`} role="option" className="palette-option"
        aria-selected={i === index} onMouseEnter={() => setIndex(i)}
        onMouseDown={e => e.preventDefault()} onClick={() => select(section)}>
        <span className="palette-option-icon" aria-hidden="true"><Icon name={PAGE_ICONS[section] ?? 'folder'} size={18} /></span>
        <span className="palette-option-copy"><strong>{section}</strong><small>Open view</small></span>
        <span className="palette-enter" aria-hidden="true">↵</span>
      </div>)}
    </div>
    {!results.length && <p className="palette-empty" role="status">No matching pages.</p>}
    <div className="palette-foot">
      <span><kbd>↑</kbd><kbd>↓</kbd> Navigate</span>
      <span><kbd>↵</kbd> Open</span>
      <button type="button" className="palette-close" onClick={onClose}>Close</button>
    </div>
  </dialog>;
}
