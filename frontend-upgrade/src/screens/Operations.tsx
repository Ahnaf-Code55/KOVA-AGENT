import { Icon, type WorkIconName } from './work-icons';
import './operations.css';

export const operationCards: { page: string; category: string; description: string; icon: WorkIconName }[] = [
  { page: 'Live dashboard', category: 'Monitoring', description: 'View workspace events, leases and handoffs.', icon: 'activity' },
  { page: 'Governor', category: 'Controls', description: 'Review limits, approvals and runtime controls.', icon: 'shield' },
  { page: 'Evals', category: 'Quality', description: 'Inspect evaluation results and benchmarks.', icon: 'flask' },
  { page: 'Audit log', category: 'History', description: 'Review recorded actions and export audit data.', icon: 'list' },
  { page: 'Diagnostics', category: 'Health', description: 'Inspect workspace diagnostics and connection issues.', icon: 'activity' },
  { page: 'Webhook server', category: 'Integrations', description: 'Manage webhook server configuration and events.', icon: 'branch' },
  { page: 'Checkpoints', category: 'Recovery', description: 'Inspect saved checkpoints and restore when needed.', icon: 'check-circle' },
  { page: 'Vault', category: 'Secrets', description: 'Manage credentials stored in the system vault.', icon: 'database' },
];

const paths: Partial<Record<WorkIconName, string>> = {
  activity: 'M8 27h28l8-12 10 24 10-17h12 M104 24h22l8-10 10 20h28',
  shield: 'M8 24h38l10-12h24 M104 36h30l10-12h28 M104 12h22l10-6h22',
  flask: 'M8 36h24l14-20h34 M104 16h22l12 20h34',
  list: 'M8 12h36l12 12h24 M8 36h36l12-12 M104 12h40 M104 24h64 M104 36h48',
  branch: 'M8 24h28l14-14h30 M36 24l14 14h30 M104 24h28l14-14h26 M132 24l14 14h26',
  'check-circle': 'M8 34h30l12-10h30 M104 24h22l12-14h34 M126 24l12 12h34',
  database: 'M8 16h34l12 8h26 M8 34h34l12-10 M104 24h30l12-8h26 M134 24l12 10h26',
};

export function OperationsArt({ icon }: { icon: WorkIconName }) {
  return <div className="operations-art" aria-hidden="true">
    <svg viewBox="0 0 180 48" fill="none" preserveAspectRatio="none">
      <path d={paths[icon] ?? paths.activity} stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      <g fill="currentColor"><circle cx="8" cy="24" r="2" /><circle cx="172" cy="24" r="2" /></g>
    </svg>
    <span><Icon name={icon} size={24} /></span>
  </div>;
}
