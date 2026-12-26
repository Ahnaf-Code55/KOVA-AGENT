import React, { useEffect, useState } from 'react';
import CommandPalette from './CommandPalette';
import FirstRunWizard, { resetWizardCompletion } from './FirstRunWizard';
import OperationsHub, { isOperationsTab, type OperationsTab } from './screens/OperationsHub';
import WorkspaceSwitcher from './WorkspaceSwitcher';
import Vault from './screens/Vault';
import Recent from './screens/Recent';
import WebhookServer from './screens/WebhookServer';
import Groups from './screens/Groups';
import Connected from './screens/Connected';
import { Icon as PageIcon, type WorkIconName } from './screens/work-icons';
import HarnessTools from './screens/HarnessTools';
import Jobs from './screens/Jobs';
import Settings from './screens/Settings';
import ContextExplorer from './screens/ContextExplorer';
import Terminal from './screens/Terminal';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { createRoot } from 'react-dom/client';
import './tokens.css';
import './style.css';
import './shell.css';
import './polish.css';
import './branched-sidebar.css';
import './motion.css';
import './screens/ops-studio.css';
import HomeComposer from './HomeComposer';
import KovaStatusPanel from './KovaStatusPanel';
import KovaWorkRun from './KovaWorkRun';
import KovaWorkbench from './KovaWorkbench';
import { WORKBENCH_LAUNCHER_ITEMS, type WorkbenchView, type WorkbenchWidthMode } from './workbenchLogic';
import FloatingAgent from './FloatingAgent';
import ShortcutsHelp from './ShortcutsHelp';
import { isShortcutsHelpTrigger } from './shortcuts';
import { safeGetItem, safeSetItem } from './storage';
import { loadChatSessions, prependChatSession, removeChatSession, saveChatSessions, type ChatSessionItem } from './chatSessions';
import { isValidRoomId } from './relayChat';
import { applyReducedMotion, applyTheme, formatSettingsHash, parseSettingsSectionFromHash, persistBrowserPreferences, readBrowserSettings } from './settingsLogic';
import kovaLogo from './assets/kova-logo.png';
import './screens/settings.css';
import './compact-type.css';
import Report from './screens/Report';
import type { ReportTask } from './reportTasks';
import MeetingRoom from './screens/MeetingRoom';
import Tasks from './screens/Tasks';
import AiTeam from './screens/AiTeam';
import Extensions from './screens/Extensions';

type Workspace = 'company' | 'personal';
const pageIcons: Record<string, WorkIconName> = {
  'KOVA Agent': 'home', 'Report': 'file-text', 'Recent': 'message',
  'Connected': 'user', 'Groups': 'users', 'Meetings': 'calendar',
  'Tasks': 'check-square', 'AI Team': 'layers', 'Operations': 'activity',
  'Context explorer': 'folder', 'Terminal': 'code', 'Live dashboard': 'activity',
  'Harness tools': 'shield', 'Governor': 'shield', 'Evals': 'flask', 'Jobs': 'board', 'Audit log': 'list', 'Diagnostics': 'activity',
  'Webhook server': 'branch', 'Workspace settings': 'gear', 'Checkpoints': 'check-circle', 'Vault': 'database',
  'Extensions': 'cube',
};
type SidebarMode = 'chat' | 'workspace';
type SidebarItem = { id: string; label: string; icon: WorkIconName };
const chatSidebarItems: SidebarItem[] = [
  { id: 'KOVA Agent', label: 'New session', icon: 'pencil' },
  { id: 'Recent', label: 'Recent', icon: 'message' },
  { id: 'Connected', label: 'Connected', icon: 'user' },
  { id: 'Groups', label: 'Groups', icon: 'users' },
];
const workspaceSidebarItems: SidebarItem[] = [
  { id: 'Meetings', label: 'Meetings', icon: 'calendar' },
  { id: 'Tasks', label: 'Tasks', icon: 'check-square' },
  { id: 'AI Team', label: 'AI Team', icon: 'layers' },
  { id: 'Extensions', label: 'Extensions', icon: 'cube' },
  { id: 'Terminal', label: 'Terminal', icon: 'code' },
  { id: 'Report', label: 'Report', icon: 'file-text' },
  { id: 'Operations', label: 'Operations', icon: 'activity' },
];
const sidebarItems: SidebarItem[] = [...chatSidebarItems, ...workspaceSidebarItems];
const chatItemIds = new Set(chatSidebarItems.map(item => item.id));
const workspaceItemIds = new Set(workspaceSidebarItems.map(item => item.id));
function modeForSection(sectionId: string): SidebarMode | null {
  if (chatItemIds.has(sectionId)) return 'chat';
  if (workspaceItemIds.has(sectionId) || isOperationsTab(sectionId)) return 'workspace';
  return null;
}
const sections = Object.keys(pageIcons);
const paths: Record<string, string> = {
  home: 'M3 10 12 3l9 7v10h-6v-6H9v6H3z',
  chat: 'M4 5h16v11H9l-5 4z',
  grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  activity: 'M3 12h4l3-8 4 16 3-8h4',
  settings: 'M12 3l3 2 4 1 1 4 2 2-2 3-1 4-4 1-3 2-3-2-4-1-1-4-2-3 2-2 1-4 4-1z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  search: 'M16 16l5 5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
};
function Icon({ name }: { name: string }) {
  return <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name] ?? paths.grid} /></svg>;
}
function App() {
  const [workspace,setWorkspace] = useState<Workspace>('company');
  const [workspaceId,setWorkspaceId] = useState<string | null>(null);
  const [previewTasks,setPreviewTasks] = useState<ReportTask[] | null>(null);
  const available = isTauri();
  const [section,setSection] = useState(() => parseSettingsSectionFromHash(window.location.hash) ? 'Workspace settings' : 'KOVA Agent');
  const [opsTab,setOpsTab] = useState<OperationsTab>('Live dashboard');
  const [sidebarMode,setSidebarMode] = useState<SidebarMode>('chat');
  const [lastChatSection,setLastChatSection] = useState('KOVA Agent');
  const [lastWorkspaceSection,setLastWorkspaceSection] = useState('Tasks');
  const [lastSection,setLastSection] = useState('KOVA Agent');
  const inSettings = section === 'Workspace settings';
  const inOperations = section === 'Operations' || isOperationsTab(section);
  const visibleSidebarItems = sidebarMode === 'chat' ? chatSidebarItems : workspaceSidebarItems;
  function navigateSection(rawNext: string) {
    const next = rawNext === 'Relay chat' ? 'Recent' : rawNext === 'Swarm graph' ? 'Live dashboard' : rawNext;
    if (section !== 'Workspace settings' && next === 'Workspace settings') {
      setLastSection(section);
    }
    const nextMode = modeForSection(next);
    if (nextMode === 'chat') {
      setSidebarMode('chat');
      setLastChatSection(next);
    } else if (nextMode === 'workspace') {
      setSidebarMode('workspace');
      setLastWorkspaceSection(isOperationsTab(next) ? 'Operations' : next);
    }
    if (isOperationsTab(next)) {
      setOpsTab(next);
      setSection('Operations');
      return;
    }
    setSection(next);
  }
  function switchSidebarMode(nextMode: SidebarMode) {
    setSidebarMode(nextMode);
    if (modeForSection(section) === nextMode) return;
    setSection(nextMode === 'chat' ? lastChatSection : lastWorkspaceSection);
  }
  function openSettingsSection(settingsSection: 'vault' | 'services' | 'repos' | 'extensions') {
    if (section !== 'Workspace settings') setLastSection(section);
    window.history.replaceState(null, '', formatSettingsHash(settingsSection));
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    setSection('Workspace settings');
  }
  const [menu,setMenu] = useState(false);
  const [homeDraft,setHomeDraft] = useState('');
  const [homeRunPrompt,setHomeRunPrompt] = useState('');
  const [homeRunBusy,setHomeRunBusy] = useState(false);
  const [homeStopSignal,setHomeStopSignal] = useState(0);
  const [recentRelayTick,setRecentRelayTick] = useState(0);
  const [homeModel,setHomeModel] = useState('OpenRouter API · Claude Sonnet 4');
  const [homeProviderId,setHomeProviderId] = useState('claude-sub');
  const [homeEngineProviderId,setHomeEngineProviderId] = useState('openrouter-api');
  const [homeEngineModel,setHomeEngineModel] = useState('anthropic/claude-sonnet-4');
  const [homeRunMode,setHomeRunMode] = useState<'engine'|'cli'>('engine');
  const [homePermissionMode,setHomePermissionMode] = useState<'manual'|'ask'|'accept_edits'|'bypass'>('ask');
  const [workbenchOpen,setWorkbenchOpen] = useState(false);
  const [workbenchView,setWorkbenchView] = useState<WorkbenchView>('launcher');
  const [workbenchWidth,setWorkbenchWidth] = useState<WorkbenchWidthMode>('dock');
  const sessionScope = workspaceId ?? workspace;
  const [chatSessions,setChatSessions] = useState<ChatSessionItem[]>(() => loadChatSessions('company'));
  const [activeSessionId,setActiveSessionId] = useState<string | null>(null);
  const [sessionResetTick,setSessionResetTick] = useState(0);
  const [relayRooms,setRelayRooms] = useState<string[]>([]);
  useEffect(() => {
    setChatSessions(loadChatSessions(sessionScope));
    setActiveSessionId(null);
  }, [sessionScope]);
  useEffect(() => {
    if (!available || !workspaceId) { setRelayRooms([]); return; }
    let active = true;
    invoke<unknown>('relay_list_rooms', { workspaceId }).then(result => {
      if (!active) return;
      const rooms = Array.isArray(result)
        ? [...new Set(result.filter((item): item is string => typeof item === 'string' && isValidRoomId(item)))].sort()
        : [];
      setRelayRooms(rooms);
    }, () => { if (active) setRelayRooms([]); });
    return () => { active = false; };
  }, [available, workspaceId]);
  function startChatSession(message: string) {
    const added = prependChatSession(chatSessions, message);
    if (!added) return;
    setChatSessions(added.sessions);
    setActiveSessionId(added.created.id);
    saveChatSessions(sessionScope, added.sessions);
    setHomeRunPrompt(message);
  }
  function openChatSession(item: ChatSessionItem) {
    setActiveSessionId(item.id);
    setHomeDraft(item.draft);
    setSessionResetTick(t => t + 1);
    navigateSection('KOVA Agent');
  }
  function deleteChatSession(id: string) {
    const next = removeChatSession(chatSessions, id);
    setChatSessions(next);
    if (activeSessionId === id) setActiveSessionId(null);
    saveChatSessions(sessionScope, next);
  }
  const [botEnabled,setBotEnabled] = useState(() => safeGetItem('kova-bot-enabled') === 'true');
  function changeBot(enabled: boolean) {
    setBotEnabled(enabled);
    safeSetItem('kova-bot-enabled', String(enabled));
  }
  const [sidebarHidden,setSidebarHidden] = useState(() => safeGetItem('kova-sidebar-hidden') === 'true');
  const [paletteOpen,setPaletteOpen] = useState(false);
  const [paletteStatus,setPaletteStatus] = useState('');
  const [shortcutsOpen,setShortcutsOpen] = useState(false);
  const [wizardOpen,setWizardOpen] = useState(false);
  const [refreshTick,setRefreshTick] = useState(0);

  async function handlePaletteAction(actionId: string) {
    setPaletteStatus('');
    if (actionId === 'shortcuts-open') {
      setShortcutsOpen(true);
      return;
    }
    if (actionId === 'theme-toggle') {
      const current = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
      const next = current === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      persistBrowserPreferences({ ...readBrowserSettings(), theme: next });
      if (available) {
        invoke('settings_update', { patch: { theme: next } }).catch(() => {});
      }
      setPaletteStatus(`Switched theme to ${next}.`);
      return;
    }
    if (actionId === 'view-refresh') {
      setRefreshTick(t => t + 1);
      setPaletteStatus('View refreshed.');
      return;
    }
    if (!available) {
      setPaletteStatus('Open the Tauri desktop app to run backend actions.');
      return;
    }
    try {
      if (actionId === 'relay-start') {
        await invoke('relay_start');
        setPaletteStatus('Relay started.');
      } else if (actionId === 'relay-stop') {
        await invoke('relay_stop');
        setPaletteStatus('Relay stopped.');
      } else if (actionId === 'eval-run-context') {
        await invoke('evals_benchmark_context');
        setPaletteStatus('Context benchmark complete. Open Evals for details.');
      } else if (actionId === 'checkpoint-save') {
        await invoke('checkpoint_save', { label: 'palette-snapshot' });
        setPaletteStatus('Saved rollback checkpoint.');
      }
    } catch (reason) {
      setPaletteStatus(String(reason));
    }
  }
  useEffect(() => {
    const initial = readBrowserSettings();
    applyTheme(initial.theme);
    applyReducedMotion(initial.reducedMotion);
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onSchemeChange = () => {
      if (readBrowserSettings().theme === 'system') applyTheme('system');
    };
    const onHashChange = () => {
      if (parseSettingsSectionFromHash(window.location.hash)) setSection('Workspace settings');
    };
    window.addEventListener('hashchange', onHashChange);
    mq.addEventListener('change', onSchemeChange);
    return () => {
      window.removeEventListener('hashchange', onHashChange);
      mq.removeEventListener('change', onSchemeChange);
    };
  }, []);
  useEffect(() => {
    if (section !== 'Workspace settings' && parseSettingsSectionFromHash(window.location.hash)) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  }, [section]);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isShortcutsHelpTrigger(e)) { e.preventDefault(); if (!e.repeat) setShortcutsOpen(true); return; }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k' && !e.isComposing) {
        e.preventDefault();
        if (!e.repeat) setPaletteOpen(open => !open);
      } else if (e.ctrlKey && e.altKey && !e.metaKey && !e.shiftKey && !e.isComposing) {
        const match = WORKBENCH_LAUNCHER_ITEMS.find(item => item.keyCode === e.key.toLowerCase());
        if (match) {
          e.preventDefault();
          if (!e.repeat) {
            setWorkbenchOpen(true);
            setWorkbenchView(match.id);
          }
        }
      } else if (e.key === 'Escape') {
        setMenu(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  function renderUtilities(inSidebar: boolean) {
    return (
      <>
        <button type="button" title="Search pages (Ctrl K)" aria-label="Search pages" onClick={() => setPaletteOpen(true)}><Icon name="search" /></button>
        <div className="profile rail-profile">
          <button type="button" title="Profile" aria-label="Profile" aria-expanded={menu} onClick={() => setMenu(!menu)}>
            <span className="rail-avatar"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></svg></span>
          </button>
          {menu && <div className={inSidebar ? 'menu sidebar-profile-menu' : 'menu'}><strong>KOVA Agent</strong><button onClick={() => { changeBot(!botEnabled); setMenu(false); }}>{botEnabled ? 'Hide agent bot' : 'Show agent bot'}</button><button onClick={() => { navigateSection('Workspace settings'); setMenu(false); }}>Settings</button></div>}
        </div>
        <button type="button" title="Settings" aria-label="Settings" aria-current={inSettings ? 'page' : undefined} aria-pressed={inSettings} onClick={() => { navigateSection('Workspace settings'); setMenu(false); }}><PageIcon name="gear" size={14} strokeWidth={1.65} /></button>
      </>
    );
  }
  return <div className="app" data-sidebar-hidden={sidebarHidden || inSettings} data-in-settings={inSettings} data-workbench={section === 'KOVA Agent' && workbenchOpen ? workbenchWidth : undefined}>
    <a className="skip-link" href="#kova-main-content">Skip to content</a>
    <nav className="app-rail" aria-label="KOVA navigation" hidden={!sidebarHidden && !inSettings}>
      {sidebarHidden && !inSettings && <button className="sidebar-toggle" aria-label={sidebarHidden ? 'Show sidebar' : 'Hide sidebar'} aria-expanded={!sidebarHidden} aria-controls="kova-sidebar" title={sidebarHidden ? 'Show sidebar' : 'Hide sidebar'} onClick={()=>{setSidebarHidden(!sidebarHidden);safeSetItem('kova-sidebar-hidden',String(!sidebarHidden));}}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/></svg></button>}
      {sidebarHidden && !inSettings && <div className="rail-pages">
        {sidebarItems.map(item => <button key={item.id} title={item.label} aria-label={item.label}
          aria-current={(item.id === 'Operations' ? inOperations : section === item.id) ? 'page' : undefined}
          onClick={() => navigateSection(item.id)}>
          <PageIcon name={item.icon} size={15} strokeWidth={1.65}/>
        </button>)}
      </div>}
      <div className="rail-bottom">{renderUtilities(false)}</div>
    </nav>
    <aside className="app-sidebar" id="kova-sidebar" hidden={sidebarHidden || inSettings}>
      <div className="sidebar-brand"><div><strong>KOVA</strong><span>Agent workspace</span></div><button className="sidebar-toggle" aria-label={sidebarHidden ? 'Show sidebar' : 'Hide sidebar'} aria-expanded={!sidebarHidden} aria-controls="kova-sidebar" title={sidebarHidden ? 'Show sidebar' : 'Hide sidebar'} onClick={()=>{setSidebarHidden(!sidebarHidden);safeSetItem('kova-sidebar-hidden',String(!sidebarHidden));}}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/></svg></button></div>
      <div className="sidebar-mode-wrap">
        <div className="sidebar-mode-switch" role="group" aria-label="Sidebar view" data-mode={sidebarMode}>
          <span className="sidebar-mode-thumb" aria-hidden="true" />
          <button type="button" className="sidebar-mode-btn" aria-pressed={sidebarMode === 'chat'} onClick={() => switchSidebarMode('chat')}>Chat</button>
          <button type="button" className="sidebar-mode-btn" aria-pressed={sidebarMode === 'workspace'} onClick={() => switchSidebarMode('workspace')}>Workspace</button>
        </div>
      </div>
      <div className="sidebar-workspaces" hidden={sidebarMode !== 'workspace'}>
        <WorkspaceSwitcher onChange={selected => {
          if (workspaceId !== selected.id) { setHomeDraft(''); setPreviewTasks(null); }
          setWorkspaceId(selected.id);
          setWorkspace(selected.kind);
        }} />
      </div>
      <div className="sidebar-scroll">
        <nav className="flat-nav" key={sidebarMode} aria-label={sidebarMode === 'chat' ? 'Chat navigation' : 'Workspace navigation'}>
          {visibleSidebarItems.map(item => {
            const active = item.id === 'Operations' ? inOperations : section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className="flat-nav-item"
                aria-current={active ? 'page' : undefined}
                onClick={() => {
                  if (item.id === 'KOVA Agent') { setActiveSessionId(null); setHomeDraft(''); setSessionResetTick(t => t + 1); }
                  navigateSection(item.id);
                }}
              >
                <PageIcon name={item.icon} size={14} strokeWidth={1.65} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
        {sidebarMode === 'chat' && (
          <>
            <div className="sidebar-premium-divider" role="separator" aria-hidden="true" />
            <section className="sidebar-sessions" aria-label="Chat sessions">
              <div className="sidebar-sessions-head">
                <span>Sessions</span>
                {(chatSessions.length + relayRooms.length) > 0 && (
                  <small>{chatSessions.length + relayRooms.length}</small>
                )}
              </div>
              {chatSessions.length === 0 && relayRooms.length === 0 ? (
                <p className="sidebar-sessions-empty">No sessions yet</p>
              ) : (
                <ul className="sidebar-sessions-list">
                  {chatSessions.map(item => (
                    <li key={item.id} className="sidebar-session-row">
                      <button
                        type="button"
                        className="sidebar-session-item"
                        aria-current={activeSessionId === item.id ? 'true' : undefined}
                        title={item.title}
                        onClick={() => openChatSession(item)}
                      >
                        <PageIcon name="message" size={11.5} strokeWidth={1.6} />
                        <span>{item.title}</span>
                      </button>
                      <button
                        type="button"
                        className="sidebar-session-remove"
                        aria-label={`Remove session ${item.title}`}
                        title="Remove session"
                        onClick={() => deleteChatSession(item.id)}
                      >
                        <PageIcon name="close" size={10} strokeWidth={1.9} />
                      </button>
                    </li>
                  ))}
                  {relayRooms.map(room => (
                    <li key={`room-${room}`} className="sidebar-session-row">
                      <button
                        type="button"
                        className="sidebar-session-item"
                        title={`#${room}`}
                        onClick={() => { setRecentRelayTick(t => t + 1); navigateSection('Recent'); }}
                      >
                        <PageIcon name="branch" size={11.5} strokeWidth={1.6} />
                        <span>#{room}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
      <div className="sidebar-footer" aria-label="Quick actions">{renderUtilities(true)}</div>
    </aside>
    <div className="shell-content">
    <div className="screen-container" id="kova-main-content" tabIndex={-1}>
      <div hidden={!inSettings}>
        <Settings
          visible={inSettings}
          activeWorkspaceId={workspaceId}
          botEnabled={botEnabled}
          sidebarHidden={sidebarHidden}
          onBotEnabledChange={changeBot}
          onSidebarHiddenChange={hidden => {
            setSidebarHidden(hidden);
            safeSetItem('kova-sidebar-hidden', String(hidden));
          }}
          onRunSetupWizard={() => { resetWizardCompletion(); setWizardOpen(true); }}
          onNavigate={navigateSection}
          onBack={() => navigateSection(lastSection === 'Workspace settings' ? 'KOVA Agent' : lastSection)}
        />
      </div>
      {inOperations && (
        <OperationsHub
          activeTab={opsTab}
          workspaceId={workspaceId}
          onSelectTab={setOpsTab}
          onOpenSettingsSection={openSettingsSection}
        />
      )}
      {section === 'Recent' && <Recent key={workspaceId ?? workspace} workspaceId={workspaceId} workspace={workspace} incomingDraft={homeDraft} onDraftImported={()=>setHomeDraft('')} openRelaySignal={recentRelayTick} />}
      {section === 'Connected' && <Connected key={workspaceId ?? workspace} workspaceId={workspaceId} workspace={workspace} />}
      {section === 'Groups' && <Groups key={workspaceId ?? workspace} workspaceId={workspaceId} workspace={workspace} />}
      {section === 'Webhook server' && <WebhookServer workspace={workspace} workspaceId={workspaceId} />}
      {section === 'Harness tools' && <HarnessTools />}
      {section === 'Context explorer' && <ContextExplorer />}
      {section === 'Terminal' && <Terminal />}
      {section === 'Extensions' && <Extensions onOpenVault={() => openSettingsSection('vault')} />}
      {section === 'Jobs' && <Jobs workspaceId={workspaceId} />}
      {section === 'Vault' && <Vault />}
      <div hidden={section !== 'Report'}>
        {section === 'Report' && <Report workspaceId={workspaceId} previewTasks={previewTasks} onNavigate={navigateSection} />}
      </div>
      <div hidden={section !== 'Meetings'}><MeetingRoom key={workspaceId ?? workspace} workspace={workspace} workspaceId={workspaceId} /></div>
      <div hidden={section !== 'Tasks'}><Tasks key={workspaceId ?? workspace} workspace={workspace} workspaceId={workspaceId} onPreviewTasksChange={setPreviewTasks} /></div>
      <div hidden={section !== 'AI Team'}><AiTeam key={workspaceId ?? workspace} workspace={workspace} workspaceId={workspaceId} onOpenTasks={() => navigateSection('Tasks')} /></div>
    </div>
    {section==='KOVA Agent' && <main className="agent-home chat-home">
      <KovaStatusPanel
        workspace={workspace}
        draft={homeDraft}
        modelName={homeModel}
        runMode={homeRunMode}
        cliProviderId={homeProviderId}
        onRunModeChange={setHomeRunMode}
        onCliProviderChange={setHomeProviderId}
        tasks={previewTasks}
        workbenchOpen={workbenchOpen}
        workbenchWidth={workbenchWidth}
        onToggleWorkbench={() => setWorkbenchOpen(prev => !prev)}
        onOpenSettings={() => navigateSection('Workspace settings')}
        onOpenExtensions={() => openSettingsSection('extensions')}
      />
      <KovaWorkbench
        open={workbenchOpen}
        widthMode={workbenchWidth}
        activeView={workbenchView}
        onSelectView={setWorkbenchView}
        onToggleWidth={() => setWorkbenchWidth(prev => (prev === 'wide' ? 'dock' : 'wide'))}
        onClose={() => setWorkbenchOpen(false)}
        onOpenTrustedRepos={() => openSettingsSection('repos')}
      />
      <div className="chat-home-inner">
        <div className="chat-home-brand"><span className="agent-home-mark" role="img" aria-label="KOVA Agent"><img src={kovaLogo} alt="" width={40} height={40}/></span><h1>Kova Work</h1></div>
        <KovaWorkRun
          workspaceId={workspaceId ?? workspace}
          providerId={homeProviderId}
          runMode={homeRunMode}
          permissionMode={homePermissionMode}
          engineProviderId={homeEngineProviderId}
          engineModel={homeEngineModel}
          onEngineModelChange={setHomeEngineModel}
          pendingPrompt={homeRunPrompt}
          resetKey={sessionResetTick}
          onClearPending={() => setHomeRunPrompt('')}
          onOpenSettings={() => openSettingsSection('repos')}
          onBusyChange={setHomeRunBusy}
          stopSignal={homeStopSignal}
          onForkPrompt={prompt => {
            const added = prependChatSession(chatSessions, prompt);
            if (added) {
              setChatSessions(added.sessions);
              setActiveSessionId(added.created.id);
              saveChatSessions(sessionScope, added.sessions);
            }
            setHomeDraft(prompt);
          }}
          onRevertPrompt={prompt => setHomeDraft(prompt)}
        />
        <HomeComposer
          draft={homeDraft}
          setDraft={setHomeDraft}
          onNavigate={navigateSection}
          onHideBot={()=>changeBot(false)}
          onModelChange={setHomeModel}
          onProviderChange={setHomeProviderId}
          permissionMode={homePermissionMode}
          onPermissionModeChange={setHomePermissionMode}
          onOpenRepos={() => openSettingsSection('repos')}
          externalBusy={homeRunBusy}
          onExternalStop={() => setHomeStopSignal(s => s + 1)}
          onEngineSelect={(id, model, label) => {
            setHomeEngineProviderId(id);
            if (model) setHomeEngineModel(model);
            setHomeModel(label);
          }}
          onStartSession={startChatSession}
          workspaceId={workspaceId}
          onOpenWorkbench={tab => { setWorkbenchOpen(true); setWorkbenchView(tab); }}
          onNewSession={() => { setActiveSessionId(null); setHomeDraft(''); setSessionResetTick(t => t + 1); }}
          onClearSession={() => { setHomeDraft(''); setSessionResetTick(t => t + 1); }}
          onOpenShortcuts={() => setShortcutsOpen(true)}
          onOpenPalette={() => setPaletteOpen(true)}
        />
      </div>
    </main>}
    {botEnabled && <FloatingAgent draft={homeDraft} setDraft={setHomeDraft} onNavigate={navigateSection} onHideBot={()=>changeBot(false)} onStartSession={msg => { navigateSection('KOVA Agent'); startChatSession(msg); }} onOpenRepos={() => openSettingsSection('repos')} />}

    </div>
    <ShortcutsHelp open={shortcutsOpen} onClose={()=>setShortcutsOpen(false)} />
    <FirstRunWizard open={wizardOpen} onClose={()=>setWizardOpen(false)} onComplete={()=>setWizardOpen(false)} />
    <CommandPalette
      sections={sections}
      onNavigate={navigateSection}
      open={paletteOpen}
      onClose={()=>{ setPaletteOpen(false); setPaletteStatus(''); }}
      onAction={id => void handlePaletteAction(id)}
      statusMessage={paletteStatus}
    />
  </div>;
}
createRoot(document.getElementById('root')!).render(<App/>);
