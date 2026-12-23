import React, { useEffect, useRef, useState } from 'react';
import './palette.css';
import { filterPalettePages, nextPaletteIndex } from './paletteNavigation';

type Props = {
  sections: string[];
  onNavigate: (section: string) => void;
  open: boolean;
  onClose: () => void;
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
    <h2 id="palette-title">Search OFFICE-X</h2>
    <input ref={input} value={query} placeholder="Search pages…" aria-label="Search pages"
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
      {results.map((section, i) => <div key={section} id={`palette-option-${i}`} role="option"
        aria-selected={i === index} onMouseEnter={() => setIndex(i)}
        onMouseDown={e => e.preventDefault()} onClick={() => select(section)}>Go to {section}</div>)}
    </div>
    {!results.length && <p role="status">No matching pages.</p>}
    <button className="palette-close" onClick={onClose}>Close <kbd>Esc</kbd></button>
  </dialog>;
}
