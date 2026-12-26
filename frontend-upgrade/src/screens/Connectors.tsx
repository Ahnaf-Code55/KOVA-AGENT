import { useCallback, useEffect, useMemo, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { CONNECTOR_CATALOG, type ConnectorCategory, type ConnectorPreset } from '../connectorCatalog';
import {
  parseMcpServers,
  parseMcpTools,
  validateMcpServerInput,
  type McpServer,
  type McpToolMeta,
} from '../extensions';
import { LoadingSkeleton } from '../UiStates';
import { BlurFade } from '../components/BlurFade';
import { NumberTicker } from '../components/NumberTicker';
import { Icon } from './work-icons';
import './diagnostics.css';
import './ops.css';
import './ops-v1.css';
import './connectors.css';

type FilterMode = 'all' | 'connected' | 'remote' | 'local' | ConnectorCategory;

function errText(reason: unknown): string {
  if (reason instanceof Error && reason.message.trim()) return reason.message.trim();
  const s = String(reason ?? '').trim();
  return s || 'Request failed';
}

function monogram(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

export default function Connectors({
  onNavigate,
  onOpenVault,
}: {
  onNavigate: (page: string) => void;
  onOpenVault: () => void;
}) {
  const available = isTauri();
  const [servers, setServers] = useState<McpServer[]>([]);
  const [loading, setLoading] = useState(available);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterMode>('all');
  const [query, setQuery] = useState('');
  const [toolsById, setToolsById] = useState<Record<string, McpToolMeta[]>>({});
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loadServers = useCallback(async () => {
    if (!available) return;
    setLoading(true);
    setError('');
    try {
      const raw = await invoke<unknown>('mcp_server_list');
      setServers(parseMcpServers(raw));
    } catch (reason) {
      setError(errText(reason));
    } finally {
      setLoading(false);
    }
  }, [available]);

  useEffect(() => {
    if (available) void loadServers();
  }, [available, loadServers]);

  const serverMap = useMemo(() => new Map(servers.map(s => [s.id, s])), [servers]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return CONNECTOR_CATALOG.filter(item => {
      const connected = serverMap.has(item.id);
      if (filter === 'connected' && !connected) return false;
      if (filter === 'remote' && item.transport !== 'https') return false;
      if (filter === 'local' && item.transport !== 'stdio') return false;
      if (['Engineering', 'Productivity', 'Design', 'Data', 'Local'].includes(filter) && item.category !== filter) return false;
      if (q && !(`${item.name} ${item.vendor} ${item.description} ${item.category}`).toLowerCase().includes(q)) return false;
      return true;
    });
  }, [filter, query, serverMap]);

  async function connectPreset(preset: ConnectorPreset) {
    if (!available || busyId) return;
    setBusyId(preset.id);
    setError('');
    setNotice('');
    try {
      const payload = validateMcpServerInput({
        id: preset.id,
        name: preset.name,
        transport: preset.transport,
        command: preset.command,
        args: preset.args,
        url: preset.url,
        secretName: preset.suggestedSecretName,
      });
      await invoke('mcp_server_add', payload);
      await loadServers();
      setNotice(
        preset.suggestedSecretName
          ? `Added ${preset.name}. Save your token as '${preset.suggestedSecretName}' in Secret vault.`
          : `Connected ${preset.name} MCP server.`,
      );
    } catch (reason) {
      setError(errText(reason));
    } finally {
      setBusyId(null);
    }
  }

  async function toggleServer(server: McpServer) {
    if (!available || busyId) return;
    setBusyId(server.id);
    setError('');
    try {
      await invoke('mcp_server_set_enabled', { id: server.id, enabled: !server.enabled });
      await loadServers();
    } catch (reason) {
      setError(errText(reason));
    } finally {
      setBusyId(null);
    }
  }

  async function disconnectServer(server: McpServer) {
    if (!available || busyId) return;
    setBusyId(server.id);
    setError('');
    setNotice('');
    try {
      await invoke('mcp_server_remove', { id: server.id });
      setToolsById(prev => {
        const next = { ...prev };
        delete next[server.id];
        return next;
      });
      await loadServers();
      setNotice(`Disconnected ${server.name}.`);
    } catch (reason) {
      setError(errText(reason));
    } finally {
      setBusyId(null);
    }
  }

  async function discoverTools(server: McpServer) {
    if (!available || busyId) return;
    setBusyId(server.id);
    setError('');
    try {
      const raw = await invoke<unknown>('mcp_server_tools', { id: server.id });
      const tools = parseMcpTools(raw);
      setToolsById(prev => ({ ...prev, [server.id]: tools }));
      setNotice(`${server.name} reported ${tools.length} tool${tools.length === 1 ? '' : 's'}.`);
    } catch (reason) {
      setError(`${server.name}: ${errText(reason)}`);
    } finally {
      setBusyId(null);
    }
  }

  const connectedCatalogCount = CONNECTOR_CATALOG.filter(c => serverMap.has(c.id)).length;
  const customServers = servers.filter(s => !CONNECTOR_CATALOG.some(c => c.id === s.id));

  return (
    <main className="kova-diagnostics kova-ops ops-v1 conn-screen">
      <header>
        <div>
          <span className="ops-eyebrow">Workspace · Connectors</span>
          <h1>Connectors</h1>
          <p>Connect KOVA-WORK to external apps, docs, issue trackers, databases, and design tools via official MCP servers. Model providers live in Settings → Model router.</p>
        </div>
        <div className="kova-ops-row">
          <button type="button" className="ops-btn" onClick={() => onNavigate('MCP')}>
            <Icon name="branch" size={14} />
            Custom MCP
          </button>
          <button type="button" className="ops-btn" onClick={onOpenVault}>
            <Icon name="database" size={14} />
            Secret vault
          </button>
          {available && (
            <button type="button" className="ops-btn" disabled={loading || Boolean(busyId)} onClick={() => void loadServers()}>
              Refresh
            </button>
          )}
        </div>
      </header>

      <div className="conn-toolbar">
        <div className="conn-chips" role="group" aria-label="Filter app connectors">
          {([
            ['all', 'All', CONNECTOR_CATALOG.length],
            ['connected', 'Connected', connectedCatalogCount],
            ['remote', 'Remote', null],
            ['local', 'Local', null],
            ['Engineering', 'Engineering', null],
            ['Productivity', 'Productivity', null],
            ['Design', 'Design', null],
            ['Data', 'Data', null],
          ] as Array<[FilterMode, string, number | null]>).map(([id, label, count]) => (
            <button key={id} type="button" className="conn-chip" aria-pressed={filter === id} onClick={() => setFilter(id)}>
              {label}{count !== null ? <> (<NumberTicker value={count} />)</> : null}
            </button>
          ))}
        </div>
        <input
          type="search"
          className="conn-search"
          aria-label="Search app connectors"
          placeholder="Search apps (GitHub, Notion, Figma…)"
          value={query}
          onChange={e => setQuery(e.target.value)}
        />
      </div>

      {!available && (
        <p className="ops-notice" role="status">
          Browser preview shows the official MCP connector directory. Open the desktop app to connect apps via Rust MCP + Secret vault.
        </p>
      )}
      {error && <p className="ops-alert" role="alert">{error}</p>}
      {notice && <p className="ops-notice" role="status">{notice}</p>}

      {loading ? (
        <section className="kova-ops-panel">
          <LoadingSkeleton label="Loading app connectors" count={4} variant="row" />
        </section>
      ) : (
        <BlurFade duration={0.2} offset={4} blur="1.5px">
          <ul className="conn-grid" aria-label="Official MCP app connectors">
            {filtered.map(preset => {
              const installed = serverMap.get(preset.id);
              const isBusy = busyId === preset.id;
              const tools = installed ? toolsById[installed.id] : undefined;
              return (
                <li key={preset.id} className="conn-card">
                  <div className="conn-card-head">
                    <div className="conn-head-left">
                      <span className="conn-monogram" aria-hidden="true">{monogram(preset.name)}</span>
                      <div className="conn-card-title">
                        <strong>{preset.name}</strong>
                        <span className="conn-card-sub">{preset.vendor} · {preset.transport === 'https' ? 'Remote MCP' : 'Local stdio'}</span>
                      </div>
                    </div>
                    <span className="kova-ops-badge" data-state={installed?.enabled ? 'ok' : undefined}>
                      {installed ? (installed.enabled ? 'Connected' : 'Paused') : preset.category}
                    </span>
                  </div>
                  <p className="conn-card-summary">{preset.description}</p>
                  <p className="conn-card-endpoint">
                    <code>{preset.url ?? `${preset.command} ${preset.args.join(' ')}`}</code>
                  </p>
                  <p className="conn-card-sub">
                    {preset.authNote}
                    {preset.suggestedSecretName ? <> · Vault key: <code>{preset.suggestedSecretName}</code></> : null}
                  </p>
                  {tools && (
                    <p className="conn-probe" data-ok="true">
                      {tools.length} tool{tools.length === 1 ? '' : 's'} discovered
                    </p>
                  )}
                  <div className="conn-actions">
                    {!installed ? (
                      <button
                        type="button"
                        className="ops-btn ops-btn--sm kova-ops-primary"
                        disabled={!available || isBusy}
                        onClick={() => void connectPreset(preset)}
                      >
                        {isBusy ? 'Connecting…' : 'Connect'}
                      </button>
                    ) : (
                      <>
                        <button type="button" className="ops-btn ops-btn--sm" disabled={isBusy} onClick={() => void toggleServer(installed)}>
                          {installed.enabled ? 'Pause' : 'Enable'}
                        </button>
                        <button type="button" className="ops-btn ops-btn--sm" disabled={isBusy} onClick={() => void discoverTools(installed)}>
                          {isBusy ? 'Checking…' : 'Tools'}
                        </button>
                        <button type="button" className="ops-btn ops-btn--sm" disabled={isBusy} onClick={() => void disconnectServer(installed)}>
                          Disconnect
                        </button>
                      </>
                    )}
                    {preset.suggestedSecretName && (
                      <button type="button" className="ops-btn ops-btn--sm" onClick={onOpenVault}>
                        Vault key
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {customServers.length > 0 && (
            <section className="kova-ops-panel" style={{ marginTop: 14 }} aria-label="Custom MCP connectors">
              <div className="kova-ops-head">
                <h2>Custom connectors ({customServers.length})</h2>
                <button type="button" className="ops-btn ops-btn--sm" onClick={() => onNavigate('MCP')}>Manage in MCP</button>
              </div>
              <ul className="kova-ops-list">
                {customServers.map(s => (
                  <li key={s.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                    <span><strong>{s.name}</strong> <code className="conn-card-sub">{s.url ?? `${s.command} ${s.args.join(' ')}`}</code></span>
                    <span className="kova-ops-badge" data-state={s.enabled ? 'ok' : undefined}>{s.enabled ? 'Connected' : 'Paused'}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </BlurFade>
      )}
    </main>
  );
}
