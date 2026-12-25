import React, { useEffect, useState } from 'react';
import CommandPalette from './CommandPalette';
import FirstRunWizard, { hasCompletedWizard, resetWizardCompletion } from './FirstRunWizard';
import Diagnostics from './screens/Diagnostics';
import LiveDashboard from './screens/LiveDashboard';
import SwarmGraph from './screens/SwarmGraph';
import WorkspaceSwitcher from './WorkspaceSwitcher';
import Vault from './screens/Vault';
import Checkpoints from './screens/Checkpoints';
import RelayChat from './screens/RelayChat';
import WebhookServer from './screens/WebhookServer';
import Groups from './screens/Groups';
import { Icon as PageIcon, type WorkIconName } from './screens/work-icons';
import Governor from './screens/Governor';
import HarnessTools from './screens/HarnessTools';
import Evals from './screens/Evals';
import Jobs from './screens/Jobs';
import Settings from './screens/Settings';
import AuditLog from './screens/AuditLog';
import ContextExplorer from './screens/ContextExplorer';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { createRoot } from 'react-dom/client';
import './tokens.css';
import './style.css';
import './shell.css';
import './polish.css';
import './branched-sidebar.css';
import './motion.css';
import HomeComposer from './HomeComposer';
import KovaStatusPanel from './KovaStatusPanel';
import BranchedMenu, { type BranchedMenuItem } from './components/BranchedMenu';
import FloatingAgent from './FloatingAgent';
import ShortcutsHelp from './ShortcutsHelp';
import { isShortcutsHelpTrigger } from './shortcuts';
import { safeGetItem, safeSetItem } from './storage';
import { applyReducedMotion, applyTheme, parseSettingsSectionFromHash, persistBrowserPreferences, readBrowserSettings } from './settingsLogic';
import kovaLogo from './assets/kova-logo.png';
import './screens/settings.css';
import People from './screens/People';
import Report from './screens/Report';
import { operationCards } from './screens/Operations';
import type { ReportTask } from './reportTasks';
import MeetingRoom from './screens/MeetingRoom';
import Tasks from './screens/Tasks';
import AiTeam from './screens/AiTeam';
import TeamActivity from './screens/TeamActivity';

type Workspace = 'company' | 'personal';
const pageIcons: Record<string, WorkIconName> = {
  'KOVA Agent': 'home', 'Report': 'file-text', 'Relay chat': 'message',
  'People': 'user', 'Agents': 'sparkle', 'Groups': 'users', 'Meetings': 'calendar', 'Team Activity': 'users',
  'Tasks': 'check-square', 'AI Team': 'layers', 'Context explorer': 'folder', 'Live dashboard': 'activity', 'Swarm graph': 'branch',
  'Harness tools': 'shield', 'Governor': 'shield', 'Evals': 'flask', 'Jobs': 'board', 'Audit log': 'list', 'Diagnostics': 'activity',
  'Webhook server': 'branch', 'Workspace settings': 'gear', 'Checkpoints': 'check-circle', 'Vault': 'database',
};
const menuGroups: { label: string; icon: WorkIconName; pages: string[] }[] = [
  { label: 'Workspace', icon: 'home', pages: ['KOVA Agent', 'Report'] },
  { label: 'Communications', icon: 'message', pages: ['Team Activity'] },
  { label: 'Work', icon: 'check-square', pages: ['Tasks', 'AI Team', 'Jobs', 'Context explorer', 'Swarm graph'] },
  { label: 'Operations', icon: 'activity', pages: [...operationCards.map(card => card.page), 'Harness tools'] },
];
const sections = Object.keys(pageIcons);
const menuItems: BranchedMenuItem[] = menuGroups.map(group => group.label === 'Communications'
  ? { label: group.label, value: 'Team Activity' } : ({
  label: group.label,
  children: group.pages.map(page => ({ value: page, label: page, icon: <PageIcon name={pageIcons[page]} size={14} strokeWidth={1.65} /> })),
}));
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
  const [lastSection,setLastSection] = useState('KOVA Agent');
  const inSettings = section === 'Workspace settings';
  function navigateSection(next: string) {
    if (section !== 'Workspace settings' && next === 'Workspace settings') {
      setLastSection(section);
    }
    setSection(next);
  }
  const [menu,setMenu] = useState(false);
  const [homeDraft,setHomeDraft] = useState('');
  const [homeModel,setHomeModel] = useState('Nova 3');
  const [homeEffort,setHomeEffort] = useState('High');
  const [botEnabled,setBotEnabled] = useState(() => safeGetItem('kova-bot-enabled') !== 'false');
  function changeBot(enabled: boolean) {
    setBotEnabled(enabled);
    safeSetItem('kova-bot-enabled', String(enabled));
  }
  const [sidebarHidden,setSidebarHidden] = useState(() => safeGetItem('kova-sidebar-hidden') === 'true');
  const [revealGroup,setRevealGroup] = useState<number | null>(null);
  const [paletteOpen,setPaletteOpen] = useState(false);
  const [paletteStatus,setPaletteStatus] = useState('');
  const [shortcutsOpen,setShortcutsOpen] = useState(false);
  const [wizardOpen,setWizardOpen] = useState(() => !hasCompletedWizard());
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
      } else if (e.key === 'Escape') {
        setMenu(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  return <div className="app" data-sidebar-hidden={sidebarHidden || inSettings} data-in-settings={inSettings}>
    <a className="skip-link" href="#kova-main-content">Skip to content</a>
    <nav className="app-rail" aria-label="KOVA navigation">
      {sidebarHidden && !inSettings && <button className="sidebar-toggle" aria-label={sidebarHidden ? 'Show sidebar' : 'Hide sidebar'} aria-expanded={!sidebarHidden} aria-controls="kova-sidebar" title={sidebarHidden ? 'Show sidebar' : 'Hide sidebar'} onClick={()=>{setRevealGroup(null);setSidebarHidden(!sidebarHidden);safeSetItem('kova-sidebar-hidden',String(!sidebarHidden));}}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/></svg></button>}
      <WorkspaceSwitcher onChange={selected => {
        if (workspaceId !== selected.id) { setHomeDraft(''); setPreviewTasks(null); }
        setWorkspaceId(selected.id);
        setWorkspace(selected.kind);
      }} />
      {sidebarHidden && !inSettings && <div className="rail-pages">
        {menuGroups.map((group, index) => <button key={group.label} title={group.label} aria-label={`Open ${group.label} menu`}
          onClick={() => { if (group.label === 'Communications') navigateSection('Team Activity'); setRevealGroup(index); setSidebarHidden(false); safeSetItem('kova-sidebar-hidden', 'false'); }}>
          <PageIcon name={group.icon} size={15} strokeWidth={1.65}/>
        </button>)}
      </div>}
      <div className="rail-bottom"><button type="button" title="Search pages" aria-label="Search pages" onClick={()=>setPaletteOpen(true)}><Icon name="search"/></button>
      <div className="profile rail-profile"><button type="button" title="Profile" aria-label="Profile" aria-expanded={menu} onClick={()=>setMenu(!menu)}><span className="rail-avatar"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg></span></button>{menu && <div className="menu"><strong>KOVA Agent</strong><button onClick={()=>{changeBot(!botEnabled);setMenu(false);}}>{botEnabled ? 'Hide agent bot' : 'Show agent bot'}</button><button onClick={()=>{navigateSection('Workspace settings');setMenu(false)}}>Settings</button></div>}</div>
      <button type="button" title="Settings" aria-label="Settings" aria-current={inSettings ? 'page' : undefined} aria-pressed={inSettings} onClick={()=>{navigateSection('Workspace settings');setMenu(false);}}><PageIcon name="gear" size={15} strokeWidth={1.65}/></button></div>
    </nav>
    <aside className="app-sidebar" id="kova-sidebar" hidden={sidebarHidden || inSettings}>
      <div className="sidebar-brand"><div><strong>KOVA</strong><span>Agent workspace</span></div><button className="sidebar-toggle" aria-label={sidebarHidden ? 'Show sidebar' : 'Hide sidebar'} aria-expanded={!sidebarHidden} aria-controls="kova-sidebar" title={sidebarHidden ? 'Show sidebar' : 'Hide sidebar'} onClick={()=>{setRevealGroup(null);setSidebarHidden(!sidebarHidden);safeSetItem('kova-sidebar-hidden',String(!sidebarHidden));}}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/></svg></button></div>
      <div className="sidebar-scroll">
        <BranchedMenu items={menuItems} defaultOpen={[0]} active={section} revealGroup={revealGroup}
          onSelect={navigateSection} color="var(--shell-ink)" accentColor="var(--shell-mark)" lineColor="var(--shell-line)"
          width={240} rowHeight={28} indent={14} trunk={3} radius={5} lineWidth={1.3} fontSize={11.5}
          drawDuration={380} foldDuration={260} />
      </div>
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
            setRevealGroup(null);
            setSidebarHidden(hidden);
            safeSetItem('kova-sidebar-hidden', String(hidden));
          }}
          onRunSetupWizard={() => { resetWizardCompletion(); setWizardOpen(true); }}
          onNavigate={navigateSection}
          onBack={() => setSection(lastSection === 'Workspace settings' ? 'KOVA Agent' : lastSection)}
        />
      </div>
      {section === 'Diagnostics' && (workspaceId ? <Diagnostics key={workspaceId} workspaceId={workspaceId} /> : <p role="status">Connect a workspace in Workspace settings to view diagnostics.</p>)}
      {section === 'Live dashboard' && <LiveDashboard />}
      {section === 'Team Activity' && <TeamActivity key={workspaceId ?? workspace} workspaceId={workspaceId} onNavigate={setSection} />}
      {section === 'Relay chat' && <RelayChat workspaceId={workspaceId} incomingDraft={homeDraft} onDraftImported={()=>setHomeDraft('')} />}
      {section === 'Groups' && <Groups key={workspaceId ?? workspace} workspaceId={workspaceId} workspace={workspace} />}
      {section === 'Webhook server' && <WebhookServer workspace={workspace} workspaceId={workspaceId} />}
      {section === 'Governor' && <Governor />}
      {section === 'Harness tools' && <HarnessTools />}
      {section === 'Evals' && <Evals />}
{section === 'Audit log' && <AuditLog />}
      {section === 'Context explorer' && <ContextExplorer />}
      {section === 'Jobs' && <Jobs workspaceId={workspaceId} />}
      {section === 'Checkpoints' && <Checkpoints />}
      {section === 'Vault' && <Vault />}
      <div hidden={section !== 'Report'}>
        {section === 'Report' && <Report workspaceId={workspaceId} previewTasks={previewTasks} onNavigate={setSection} />}
      </div>
      <div hidden={section !== 'People'}><People key={workspaceId ?? workspace} workspace={workspace} workspaceId={workspaceId} /></div>
      {section === 'Agents' && <People key={workspaceId ?? workspace} workspace={workspace} workspaceId={workspaceId} mode="agents" />}
      <div hidden={section !== 'Meetings'}><MeetingRoom key={workspaceId ?? workspace} workspace={workspace} workspaceId={workspaceId} /></div>
      <div hidden={section !== 'Tasks'}><Tasks key={workspaceId ?? workspace} workspace={workspace} workspaceId={workspaceId} onPreviewTasksChange={setPreviewTasks} /></div>
      <div hidden={section !== 'AI Team'}><AiTeam key={workspaceId ?? workspace} workspace={workspace} workspaceId={workspaceId} onOpenTasks={() => setSection('Tasks')} /></div>
    </div>
    {section==='KOVA Agent' && <main className="agent-home chat-home">
      <KovaStatusPanel
        workspace={workspace}
        draft={homeDraft}
        modelName={homeModel}
        effort={homeEffort}
        tasks={previewTasks}
        onNavigate={navigateSection}
      />
      <div className="chat-home-inner">
        <div className="chat-home-brand"><span className="agent-home-mark" role="img" aria-label="KOVA Agent"><img src={kovaLogo} alt="" width={40} height={40}/></span><h1>Kova Work</h1></div>
        <HomeComposer
          draft={homeDraft}
          setDraft={setHomeDraft}
          onNavigate={setSection}
          onHideBot={()=>changeBot(false)}
          onModelChange={setHomeModel}
          onEffortChange={setHomeEffort}
        />
      </div>
    </main>}
    {botEnabled && <FloatingAgent draft={homeDraft} setDraft={setHomeDraft} onNavigate={setSection} onHideBot={()=>changeBot(false)} />}

    </div>
    <ShortcutsHelp open={shortcutsOpen} onClose={()=>setShortcutsOpen(false)} />
    <FirstRunWizard open={wizardOpen} onClose={()=>setWizardOpen(false)} onComplete={()=>setWizardOpen(false)} />
    <CommandPalette
      sections={sections}
      onNavigate={setSection}
      open={paletteOpen}
      onClose={()=>{ setPaletteOpen(false); setPaletteStatus(''); }}
      onAction={id => void handlePaletteAction(id)}
      statusMessage={paletteStatus}
    />
  </div>;
}
createRoot(document.getElementById('root')!).render(<App/>);
