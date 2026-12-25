import LiveDashboard from './LiveDashboard';
import Governor from './Governor';
import Evals from './Evals';
import AuditLog from './AuditLog';
import Diagnostics from './Diagnostics';
import Checkpoints from './Checkpoints';
import { Icon, type WorkIconName } from './work-icons';
import './operations-hub.css';

export type OperationsTab =
  | 'Live dashboard'
  | 'Governor'
  | 'Evals'
  | 'Audit log'
  | 'Diagnostics'
  | 'Checkpoints';

export const OPERATIONS_TABS: { id: OperationsTab; label: string; icon: WorkIconName }[] = [
  { id: 'Live dashboard', label: 'Live', icon: 'activity' },
  { id: 'Governor', label: 'Governor', icon: 'shield' },
  { id: 'Evals', label: 'Evals', icon: 'flask' },
  { id: 'Audit log', label: 'Audit', icon: 'list' },
  { id: 'Diagnostics', label: 'Diagnostics', icon: 'board' },
  { id: 'Checkpoints', label: 'Checkpoints', icon: 'check-circle' },
];

export function isOperationsTab(section: string): section is OperationsTab {
  return OPERATIONS_TABS.some(tab => tab.id === section);
}

export default function OperationsHub({
  activeTab,
  workspaceId,
  onSelectTab,
  onOpenSettingsSection,
}: {
  activeTab: OperationsTab;
  workspaceId: string | null;
  onSelectTab: (tab: OperationsTab) => void;
  onOpenSettingsSection: (settingsSection: 'vault' | 'services' | 'repos') => void;
}) {
  return (
    <div className="ops-hub">
      <div className="ops-hub-bar" role="navigation" aria-label="Operations sections">
        <div className="ops-hub-tabs" role="tablist" aria-label="Operations tabs">
          {OPERATIONS_TABS.map(tab => {
            const active = tab.id === activeTab;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                className="ops-hub-tab"
                onClick={() => onSelectTab(tab.id)}
              >
                <Icon name={tab.icon} size={13.5} strokeWidth={1.7} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
        <div className="ops-hub-links" aria-label="Moved to Settings">
          <button type="button" className="ops-hub-link" onClick={() => onOpenSettingsSection('vault')}>Vault</button>
          <button type="button" className="ops-hub-link" onClick={() => onOpenSettingsSection('services')}>Webhooks</button>
          <button type="button" className="ops-hub-link" onClick={() => onOpenSettingsSection('repos')}>Harness</button>
        </div>
      </div>

      <div className="ops-hub-body" role="tabpanel" key={activeTab}>
        {activeTab === 'Live dashboard' && <LiveDashboard />}
        {activeTab === 'Governor' && <Governor />}
        {activeTab === 'Evals' && <Evals />}
        {activeTab === 'Audit log' && <AuditLog />}
        {activeTab === 'Diagnostics' && (
          workspaceId
            ? <Diagnostics key={workspaceId} workspaceId={workspaceId} />
            : (
              <main className="kova-diagnostics kova-ops ops-v1">
                <header>
                  <div>
                    <span className="ops-eyebrow">Operations · Diagnostics</span>
                    <h1>Diagnostics</h1>
                    <p>Connect a workspace in Settings to inspect workspace-scoped usage and audit diagnostics.</p>
                  </div>
                  <button type="button" className="ops-btn" onClick={() => onOpenSettingsSection('repos')}>
                    Open Settings
                  </button>
                </header>
              </main>
            )
        )}
        {activeTab === 'Checkpoints' && <Checkpoints />}
      </div>
    </div>
  );
}
