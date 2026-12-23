import React, { useEffect, useRef, useState } from 'react';
import './tokens.css';
import './style.css';
import CommandPalette from './CommandPalette';
import Diagnostics from './screens/Diagnostics';
import LiveDashboard from './screens/LiveDashboard';
import WorkspaceSwitcher from './WorkspaceSwitcher';
import Vault from './screens/Vault';
import Checkpoints from './screens/Checkpoints';
import RelayChat from './screens/RelayChat';
import Governor from './screens/Governor';
import Evals from './screens/Evals';
import People from './screens/People';
import EmployeeOverview from './screens/EmployeeOverview';
import MeetingRoom from './screens/MeetingRoom';
import Tasks from './screens/Tasks';
import AiTeam from './screens/AiTeam';
import WorkspaceHome, { type ChannelMessage, type Workspace } from './WorkspaceHome';
import { NAV_GROUPS, sections } from './navigation';
import { Icon } from './screens/work-icons';
import { isTauri } from '@tauri-apps/api/core';
import { createRoot } from 'react-dom/client';
import kovaLogo from './assets/kova-logo.png';

type Channels = Record<string, ChannelMessage[]>;

const initial: Record<Workspace, Channels> = {
  company: {
    'release-planning': [
      { author: 'Maya', text: 'Can we review the release scope?' },
      { author: 'Ahnaf', text: 'Yes, let’s do that. @Atlas can you put together a proposed plan based on the latest changes and share it here for review?' },
    ],
    engineering: [],
    reviews: [],
  },
  personal: {
    notes: [{ author: 'Ahnaf', text: 'Welcome to my personal workspace.' }],
    projects: [],
    ideas: [],
  },
};

const liveSections = new Set([
  'Overview',
  'Relay chat',
  'Governor',
  'Evals',
  'Live dashboard',
  'Diagnostics',
  'Workspace settings',
  'Checkpoints',
  'Vault',
  'People',
  'Meetings',
  'Tasks',
  'AI Team',
]);

function App() {
  const [workspace, setWorkspace] = useState<Workspace>('company');
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const available = isTauri();
  const [theme, setTheme] = useState<'light' | 'dark'>(() => (localStorage.getItem('office-x-theme') === 'dark' ? 'dark' : 'light'));
  const [section, setSection] = useState('Workspaces');
  const [department, setDepartment] = useState('Engineering');
  const workspaceKey = workspaceId ?? workspace;
  const [channels, setChannels] = useState<Record<string, string>>({});
  const channel = channels[workspaceKey] ?? (workspace === 'company' ? 'release-planning' : 'notes');
  const setChannel = (value: string) => setChannels((current) => ({ ...current, [workspaceKey]: value }));
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('office-x-theme', theme);
  }, [theme]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k' && !e.isComposing) {
        e.preventDefault();
        if (!e.repeat) setPaletteOpen((open) => !open);
      } else if (e.key === 'Escape') {
        setMenu(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenu(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [menu]);

  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draftKey = JSON.stringify([workspaceKey, channel]);
  const draft = drafts[draftKey] ?? '';
  const setDraft = (value: string) => setDrafts((current) => ({ ...current, [draftKey]: value }));
  const [messages, setMessages] = useState<Record<string, Channels>>(initial);
  const [notice, setNotice] = useState('');

  function navigate(next: string) {
    setSection(next);
    setMenu(false);
  }

  function send(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.trim()) return;
    setMessages((current) => ({
      ...current,
      [workspaceKey]: {
        ...(current[workspaceKey] ?? {}),
        [channel]: [
          ...(current[workspaceKey]?.[channel] ?? []),
          { author: 'Ahnaf', text: draft.trim() },
        ],
      },
    }));
    setDraft('');
  }

  function toggleTheme() {
    setTheme((current) => (current === 'light' ? 'dark' : 'light'));
    setMenu(false);
  }

  function selectWorkspace(kind: Workspace) {
    setWorkspace(kind);
    setDepartment(kind === 'company' ? 'Engineering' : 'Personal');
    setMenu(false);
  }

  const showLive = available && liveSections.has(section);

  return (
    <div className="app" data-theme={theme}>
      <a className="skip-link" href="#kova-main-content">Skip to content</a>

      <header className="app-topbar">
        <a
          className="brand"
          href="#kova-main-content"
          aria-label="KOVA AGENT — workspace home"
          onClick={(event) => { event.preventDefault(); navigate('Workspaces'); }}
        >
          <img className="brand-logo" src={kovaLogo} alt="" width={34} height={34} />
          <span className="brand-copy">
            <strong>KOVA</strong>
            <small>AGENT</small>
          </span>
        </a>

        <div className="topbar-context" aria-label="Current location">
          <span className="topbar-workspace">{workspace === 'company' ? 'Company workspace' : 'Personal workspace'}</span>
          <span className="topbar-slash" aria-hidden="true">/</span>
          <span className="topbar-section">{section}</span>
        </div>

        <div className="topbar-actions">
          <button
            type="button"
            className="topbar-search"
            aria-label="Search views"
            aria-haspopup="dialog"
            aria-keyshortcuts="Control+K Meta+K"
            onClick={() => setPaletteOpen(true)}
          >
            <Icon name="search" size={17} />
            <span>Search views…</span>
            <kbd>Ctrl K</kbd>
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Notifications"
            title="Notifications"
            onClick={() => setNotice('No new notifications.')}
          >
            <Icon name="bell" size={19} />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
            title={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
            onClick={toggleTheme}
          >
            <Icon name={theme === 'light' ? 'moon' : 'sun'} size={19} />
          </button>

          <div className="profile" ref={menuRef}>
            <button
              type="button"
              className="profile-button"
              aria-label="Account menu for Ahnaf"
              aria-haspopup="menu"
              aria-expanded={menu}
              onClick={() => setMenu((open) => !open)}
            >
              <span className="avatar" aria-hidden="true">A</span>
              <span className="profile-copy">
                <strong>Ahnaf</strong>
                <small>{workspace === 'company' ? 'Company workspace' : 'Personal workspace'}</small>
              </span>
              <Icon name="chevron-down" size={16} />
            </button>
            {menu && (
              <div className="menu" role="menu" aria-label="Account menu">
                <div className="menu-heading">
                  <strong>Workspace</strong>
                  <span>{available ? 'Backend connected' : 'Browser preview'}</span>
                </div>
                {available ? (
                  <button type="button" role="menuitem" onClick={() => navigate('Workspace settings')}>
                    <Icon name="gear" size={16} />
                    Workspace settings
                  </button>
                ) : (
                  <>
                    <button type="button" role="menuitem" onClick={() => selectWorkspace('company')}>
                      <Icon name="layers" size={16} />
                      Company workspace {workspace === 'company' ? '✓' : ''}
                    </button>
                    <button type="button" role="menuitem" onClick={() => selectWorkspace('personal')}>
                      <Icon name="user" size={16} />
                      Personal workspace {workspace === 'personal' ? '✓' : ''}
                    </button>
                  </>
                )}
                <div className="menu-divider" role="separator" />
                <button type="button" role="menuitem" onClick={toggleTheme}>
                  <Icon name={theme === 'light' ? 'moon' : 'sun'} size={16} />
                  Switch to {theme === 'light' ? 'dark' : 'light'} mode
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      <div className="app-body">
        <aside className="app-sidebar" aria-label="Primary navigation">
          <div className="sidebar-workspace">
            <span className="workspace-monogram" aria-hidden="true">{workspace === 'company' ? 'CO' : 'PE'}</span>
            <div>
              <strong>{workspace === 'company' ? 'Company workspace' : 'Personal workspace'}</strong>
              <span>{workspace === 'company' ? 'OQVIAN operations' : 'Private local space'}</span>
            </div>
          </div>

          <nav className="sidebar-nav" aria-label="Main navigation">
            {NAV_GROUPS.map((group) => (
              <section key={group.id} className="nav-group" aria-labelledby={`nav-group-${group.id}`}>
                <h2 id={`nav-group-${group.id}`} className="nav-group-label">{group.label}</h2>
                <div className="nav-list">
                  {group.items.map((item) => {
                    const active = section === item.label;
                    return (
                      <button
                        key={item.label}
                        type="button"
                        className={`nav-item ${active ? 'is-active' : ''}`}
                        aria-label={item.label}
                        aria-current={active ? 'page' : undefined}
                        title={item.hint}
                        onClick={() => navigate(item.label)}
                      >
                        <Icon name={item.icon} size={18} />
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}
          </nav>

          <div className="sidebar-footer">
            <div className={`backend-status ${showLive ? 'is-live' : ''}`}>
              <span className="backend-dot" aria-hidden="true" />
              <div>
                <strong>{showLive ? 'Live Tauri backend' : 'Browser preview'}</strong>
                <small>{showLive ? 'Workspace-isolated Rust IPC' : available ? 'Preview data in this view' : 'Demo data · No accounts connected'}</small>
              </div>
            </div>
          </div>
        </aside>

        <div className="screen-container" id="kova-main-content" tabIndex={-1}>
          <div hidden={section !== 'Workspace settings'} className="workspace-settings-page">
            <header className="page-heading">
              <span className="page-eyebrow">System</span>
              <h1>Workspace settings</h1>
              <p>Switch or create a workspace. The active workspace scopes every live backend screen.</p>
            </header>
            <div className="workspace-settings-card">
              <WorkspaceSwitcher onChange={(selected) => {
                setWorkspaceId(selected.id);
                setWorkspace(selected.kind);
                setDepartment(selected.kind === 'company' ? 'Engineering' : 'Personal');
              }} />
            </div>
          </div>

          {section === 'Diagnostics' && (
            workspaceId
              ? <Diagnostics key={workspaceId} workspaceId={workspaceId} />
              : <div className="connection-prompt" role="status">
                  <span className="connection-prompt-icon" aria-hidden="true"><Icon name="database" size={20} /></span>
                  <div>
                    <strong>Workspace required</strong>
                    <p>Connect a workspace in Workspace settings to view diagnostics.</p>
                    <button type="button" className="shell-btn" onClick={() => navigate('Workspace settings')}>Open workspace settings</button>
                  </div>
                </div>
          )}
          {section === 'Live dashboard' && <LiveDashboard />}
          {section === 'Relay chat' && <RelayChat workspaceId={workspaceId} />}
          {section === 'Governor' && <Governor />}
          {section === 'Evals' && <Evals />}
          {section === 'Checkpoints' && <Checkpoints />}
          {section === 'Vault' && <Vault />}

          <div hidden={section !== 'Overview'}><EmployeeOverview workspace={workspace} workspaceId={workspaceId} /></div>
          <div hidden={section !== 'People'}><People workspace={workspace} workspaceId={workspaceId} /></div>
          <div hidden={section !== 'Meetings'}><MeetingRoom workspace={workspace} workspaceId={workspaceId} /></div>
          <div hidden={section !== 'Tasks'}><Tasks workspace={workspace} workspaceId={workspaceId} /></div>
          <div hidden={section !== 'AI Team'}><AiTeam workspace={workspace} workspaceId={workspaceId} onOpenTasks={() => setSection('Tasks')} /></div>

          {section === 'Workspaces' && (
            <WorkspaceHome
              workspace={workspace}
              department={department}
              onDepartmentChange={setDepartment}
              channel={channel}
              onChannelChange={setChannel}
              messages={messages[workspaceKey]?.[channel] ?? []}
              draft={draft}
              onDraftChange={setDraft}
              onSend={send}
              onNavigate={navigate}
              onNotice={setNotice}
            />
          )}
        </div>
      </div>

      {notice && (
        <div className="notice" role="status">
          <span>{notice}</span>
          <button type="button" aria-label="Dismiss" onClick={() => setNotice('')}>
            <Icon name="close" size={15} />
          </button>
        </div>
      )}

      <CommandPalette sections={sections} onNavigate={setSection} open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
