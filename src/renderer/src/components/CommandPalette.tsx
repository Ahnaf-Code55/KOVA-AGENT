import { useEffect, useMemo, useRef, useState } from 'react';
import type { Agent } from '@/store/store';
import type { ProNavKey } from './ProViews';

export interface CommandPaletteItem {
  id: string;
  group: 'Agents' | 'Navigate' | 'Actions' | 'Commands';
  label: string;
  hint?: string;
  icon: string;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  agents: Agent[];
  theme: 'light' | 'dark';
  outputOpen: boolean;
  onSelectAgent: (id: string) => void;
  onNavigate: (nav: ProNavKey) => void;
  onToggleTheme: () => void;
  onToggleOutput: () => void;
  onOpenSettings: () => void;
  onAddAgent: () => void;
  onInsertCommand: (cmd: string) => void;
}

const NAV_COMMANDS: Array<{ key: ProNavKey; label: string; icon: string }> = [
  { key: 'home', label: 'Home Floor', icon: '⌂' },
  { key: 'tasks', label: 'Tasks Kanban', icon: '☰' },
  { key: 'harness', label: 'Harness Engine', icon: '🛡' },
  { key: 'inbox', label: 'Inbox & Approvals', icon: '✉' },
  { key: 'automations', label: 'Automations', icon: '⚡' },
  { key: 'memory', label: 'Agent Memory', icon: '◎' },
  { key: 'capabilities', label: 'Capabilities (MCP)', icon: '⚙' },
  { key: 'integrations', label: 'Integrations', icon: '⌘' },
  { key: 'temps', label: 'Temp Workers', icon: '◌' }
];

export function CommandPalette({
  open,
  onClose,
  agents,
  theme,
  outputOpen,
  onSelectAgent,
  onNavigate,
  onToggleTheme,
  onToggleOutput,
  onOpenSettings,
  onAddAgent,
  onInsertCommand
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const items = useMemo<CommandPaletteItem[]>(() => {
    const out: CommandPaletteItem[] = [];
    for (const a of agents) {
      out.push({
        id: `agent:${a.id}`,
        group: 'Agents',
        label: a.name,
        hint: a.isGod ? 'orchestrator' : a.model || a.provider || 'agent',
        icon: '●',
        run: () => {
          onSelectAgent(a.id);
          onNavigate('home');
        }
      });
    }
    for (const n of NAV_COMMANDS) {
      out.push({
        id: `nav:${n.key}`,
        group: 'Navigate',
        label: `Go to ${n.label}`,
        hint: 'view',
        icon: n.icon,
        run: () => onNavigate(n.key)
      });
    }
    out.push(
      {
        id: 'act:theme',
        group: 'Actions',
        label: theme === 'light' ? 'Switch to Dark Mode' : 'Switch to Light Mode',
        hint: 'appearance',
        icon: theme === 'light' ? '☾' : '☀',
        run: onToggleTheme
      },
      {
        id: 'act:output',
        group: 'Actions',
        label: outputOpen ? 'Hide Live Output Drawer' : 'Show Live Output Drawer',
        hint: 'panel',
        icon: '▤',
        run: onToggleOutput
      },
      {
        id: 'act:add-agent',
        group: 'Actions',
        label: 'Add New Agent',
        hint: 'create',
        icon: '+',
        run: onAddAgent
      },
      {
        id: 'act:settings',
        group: 'Actions',
        label: 'Open Settings',
        hint: 'config',
        icon: '⚙',
        run: onOpenSettings
      },
      {
        id: 'cmd:task',
        group: 'Commands',
        label: '/task',
        hint: 'assign a task card',
        icon: '/',
        run: () => onInsertCommand('/task ')
      },
      {
        id: 'cmd:status',
        group: 'Commands',
        label: '/status',
        hint: 'ask current status',
        icon: '/',
        run: () => onInsertCommand('/status')
      },
      {
        id: 'cmd:compact',
        group: 'Commands',
        label: '/compact',
        hint: 'compact agent context',
        icon: '/',
        run: () => onInsertCommand('/compact')
      },
      {
        id: 'cmd:clear',
        group: 'Commands',
        label: '/clear',
        hint: 'reset conversation',
        icon: '/',
        run: () => onInsertCommand('/clear')
      },
      {
        id: 'cmd:steer',
        group: 'Commands',
        label: '/steer',
        hint: 'steer active turn',
        icon: '/',
        run: () => onInsertCommand('/steer ')
      }
    );
    return out;
  }, [agents, theme, outputOpen, onSelectAgent, onNavigate, onToggleTheme, onToggleOutput, onOpenSettings, onAddAgent, onInsertCommand]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) =>
      `${item.label} ${item.hint ?? ''} ${item.group}`.toLowerCase().includes(q)
    );
  }, [items, query]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    const id = window.setTimeout(() => inputRef.current?.focus(), 10);
    return () => window.clearTimeout(id);
  }, [open]);

  useEffect(() => {
    if (activeIndex >= filtered.length) {
      setActiveIndex(Math.max(0, filtered.length - 1));
    }
  }, [filtered.length, activeIndex]);

  if (!open) return null;

  const runItem = (item: CommandPaletteItem | undefined) => {
    if (!item) return;
    onClose();
    item.run();
  };

  return (
    <div
      className="ox-cmdk-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Command Palette"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ox-cmdk-panel">
        <div className="ox-cmdk-search-row">
          <span className="ox-cmdk-glass" aria-hidden="true">⌘</span>
          <input
            ref={inputRef}
            type="text"
            className="ox-cmdk-input"
            placeholder="Jump to agent, view, command, or action…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIndex((i) => (filtered.length ? (i + 1) % filtered.length : 0));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIndex((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                runItem(filtered[activeIndex]);
              }
            }}
          />
          <kbd className="ox-cmdk-esc">Esc</kbd>
        </div>

        <div className="ox-cmdk-list" role="listbox">
          {filtered.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={idx === activeIndex}
              className={`ox-cmdk-item ${idx === activeIndex ? 'active' : ''}`}
              onMouseEnter={() => setActiveIndex(idx)}
              onClick={() => runItem(item)}
            >
              <span className="ox-cmdk-icon">{item.icon}</span>
              <span className="ox-cmdk-label">{item.label}</span>
              <span className="ox-cmdk-group">{item.hint || item.group}</span>
            </button>
          ))}
          {filtered.length === 0 && (
            <div className="ox-cmdk-empty">No matching commands for “{query}”.</div>
          )}
        </div>
      </div>
    </div>
  );
}
