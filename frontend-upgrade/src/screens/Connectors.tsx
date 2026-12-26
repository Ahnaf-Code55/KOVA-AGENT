import { useCallback, useEffect, useMemo, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import {
  PREVIEW_PROVIDERS,
  methodBadgeLabel,
  type ProviderStatus,
} from '../providersCatalog';
import { LoadingSkeleton } from '../UiStates';
import { Icon } from './work-icons';
import { BlurFade } from '../components/BlurFade';
import { NumberTicker } from '../components/NumberTicker';
import './diagnostics.css';
import './ops.css';
import './ops-v1.css';
import './connectors.css';

type FilterMode = 'all' | 'connected' | 'api_key' | 'cli' | 'local';
type ProbeResult = { id: string; ok: boolean; kind: string; summary: string };

type ServiceTile = {
  id: string;
  label: string;
  meta: string;
  live: boolean;
  onClick: () => void;
};

export default function Connectors({
  onNavigate,
  onOpenVault,
}: {
  onNavigate: (page: string) => void;
  onOpenVault: () => void;
}) {
  const available = isTauri();
  const [providers, setProviders] = useState<ProviderStatus[]>(available ? [] : PREVIEW_PROVIDERS);
  const [loading, setLoading] = useState(available);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterMode>('all');
  const [query, setQuery] = useState('');
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [probes, setProbes] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [mcpCount, setMcpCount] = useState<number | null>(null);
  const [pluginCount, setPluginCount] = useState<number | null>(null);
  const [skillCount, setSkillCount] = useState<number | null>(null);
  const [relayLive, setRelayLive] = useState(false);

  const loadAll = useCallback(async () => {
    if (!available) return;
    setLoading(true);
    setError('');
    const [provRes, mcpRes, bundleRes, relayRes] = await Promise.allSettled([
      invoke<ProviderStatus[]>('providers_list'),
      invoke<Array<{ enabled?: boolean }>>('mcp_server_list'),
      invoke<Array<{ kind?: string; enabled?: boolean }>>('plugin_bundle_list'),
      invoke<{ running?: boolean }>('relay_status'),
    ]);
    if (provRes.status === 'fulfilled' && Array.isArray(provRes.value)) {
      setProviders(provRes.value);
    } else if (provRes.status === 'rejected') {
      setError(String(provRes.reason));
    }
    if (mcpRes.status === 'fulfilled' && Array.isArray(mcpRes.value)) {
      setMcpCount(mcpRes.value.filter(s => s.enabled !== false).length);
    }
    if (bundleRes.status === 'fulfilled' && Array.isArray(bundleRes.value)) {
      const enabled = bundleRes.value.filter(b => b.enabled !== false);
      setPluginCount(enabled.filter(b => b.kind === 'plugin').length);
      setSkillCount(enabled.filter(b => b.kind === 'skill').length);
    }
    if (relayRes.status === 'fulfilled') {
      setRelayLive(Boolean(relayRes.value?.running));
    }
    setLoading(false);
  }, [available]);

  useEffect(() => {
    if (available) void loadAll();
  }, [available, loadAll]);

  function replaceProvider(updated: ProviderStatus) {
    setProviders(prev => prev.map(p => (p.id === updated.id ? updated : p)));
  }

  async function saveKey(item: ProviderStatus) {
    const val = (keyDrafts[item.id] ?? '').trim();
    if (!available || !val || busyId) return;
    setBusyId(item.id);
    setError('');
    setNotice('');
    try {
      const updated = await invoke<ProviderStatus>('providers_set_api_key', { id: item.id, apiKey: val });
      replaceProvider(updated);
      setKeyDrafts(prev => ({ ...prev, [item.id]: '' }));
      setNotice(`Saved API key for ${updated.label} to OS Keychain / Vault.`);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusyId(null);
    }
  }

  async function toggleProvider(item: ProviderStatus) {
    if (!available || busyId) return;
    setBusyId(item.id);
    setError('');
    try {
      const updated = await invoke<ProviderStatus>('providers_toggle', { id: item.id, enabled: !item.enabled });
      replaceProvider(updated);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusyId(null);
    }
  }

  async function testProvider(item: ProviderStatus) {
    if (!available || busyId) return;
    setBusyId(item.id);
    setError('');
    try {
      const res = await invoke<ProbeResult>('providers_test', { id: item.id });
      setProbes(prev => ({ ...prev, [item.id]: { ok: res.ok, text: res.summary } }));
    } catch (reason) {
      setProbes(prev => ({ ...prev, [item.id]: { ok: false, text: String(reason) } }));
    } finally {
      setBusyId(null);
    }
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return providers.filter(p => {
      if (filter === 'connected' && !p.ready) return false;
      if (filter === 'api_key' && p.authMethod !== 'api_key') return false;
      if (filter === 'cli' && p.authMethod !== 'subscription' && p.authMethod !== 'oauth') return false;
      if (filter === 'local' && p.authMethod !== 'local') return false;
      if (q && !(`${p.label} ${p.id} ${p.modelHint ?? ''}`).toLowerCase().includes(q)) return false;
      return true;
    });
  }, [providers, filter, query]);

  const serviceTiles: ServiceTile[] = [
    {
      id: 'mcp',
      label: 'MCP Servers',
      meta: available ? `${mcpCount ?? 0} enabled` : 'Desktop app',
      live: Boolean(available && (mcpCount ?? 0) > 0),
      onClick: () => onNavigate('MCP'),
    },
    {
      id: 'plugins',
      label: 'Plugins',
      meta: available ? `${pluginCount ?? 0} enabled` : 'Desktop app',
      live: Boolean(available && (pluginCount ?? 0) > 0),
      onClick: () => onNavigate('Plugins'),
    },
    {
      id: 'skills',
      label: 'Skills',
      meta: available ? `${skillCount ?? 0} installed` : 'Desktop app',
      live: Boolean(available && (skillCount ?? 0) > 0),
      onClick: () => onNavigate('Skills'),
    },
    {
      id: 'relay',
      label: 'Shared Office Relay',
      meta: available ? (relayLive ? 'Running' : 'Stopped') : 'Desktop app',
      live: relayLive,
      onClick: () => onNavigate('Recent'),
    },
  ];

  const connectedCount = providers.filter(p => p.ready).length;

  return (
    <main className="kova-diagnostics kova-ops ops-v1 conn-screen">
      <header>
        <div>
          <span className="ops-eyebrow">Workspace · Connectors</span>
          <h1>Connectors</h1>
          <p>Connect model providers, local CLIs, endpoints, and tools. API keys are stored write-only in your OS Keychain / Vault.</p>
        </div>
        <div className="kova-ops-row">
          <button type="button" className="ops-btn" onClick={onOpenVault}>
            <Icon name="database" size={14} />
            Secret vault
          </button>
          {available && (
            <button type="button" className="ops-btn" disabled={loading || Boolean(busyId)} onClick={() => void loadAll()}>
              Refresh
            </button>
          )}
        </div>
      </header>

      <section className="conn-services-strip" aria-label="Tool connectors">
        {serviceTiles.map(tile => (
          <button key={tile.id} type="button" className="conn-service-tile" onClick={tile.onClick}>
            <span className="conn-service-copy">
              <strong>{tile.label}</strong>
              <span>{tile.meta}</span>
            </span>
            <span className="kova-ops-badge" data-state={tile.live ? 'ok' : undefined}>
              {tile.live ? 'Active' : 'Open'}
            </span>
          </button>
        ))}
      </section>

      <div className="conn-toolbar">
        <div className="conn-chips" role="group" aria-label="Filter connectors">
          {([
            ['all', 'All', providers.length],
            ['connected', 'Connected', connectedCount],
            ['api_key', 'API keys', null],
            ['cli', 'CLIs', null],
            ['local', 'Local', null],
          ] as Array<[FilterMode, string, number | null]>).map(([id, label, count]) => (
            <button key={id} type="button" className="conn-chip" aria-pressed={filter === id} onClick={() => setFilter(id)}>
              {label}{count !== null ? <> (<NumberTicker value={count} />)</> : null}
            </button>
          ))}
        </div>
        <input
          type="search"
          className="conn-search"
          aria-label="Search connectors"
          placeholder="Search providers…"
          value={query}
          onChange={e => setQuery(e.target.value)}
        />
      </div>

      {!available && (
        <p className="ops-notice" role="status">
          Browser preview shows the connector catalog. Open the Tauri desktop app to store Vault keys and test connections.
        </p>
      )}
      {error && <p className="ops-alert" role="alert">{error}</p>}
      {notice && <p className="ops-notice" role="status">{notice}</p>}

      {loading ? (
        <section className="kova-ops-panel">
          <LoadingSkeleton label="Loading connectors" count={4} variant="row" />
        </section>
      ) : (
        <BlurFade duration={0.2} offset={4} blur="1.5px">
          <ul className="conn-grid" aria-label="Model and CLI connectors">
          {filtered.map(item => {
            const probe = probes[item.id];
            const isBusy = busyId === item.id;
            return (
              <li key={item.id} className="conn-card">
                <div className="conn-card-head">
                  <div className="conn-card-title">
                    <strong>{item.label}</strong>
                    <span className="conn-card-sub">{methodBadgeLabel(item.authMethod)}{item.modelHint ? ` · ${item.modelHint}` : ''}</span>
                  </div>
                  <span className="kova-ops-badge" data-state={item.ready ? 'ok' : item.enabled ? undefined : 'missing'}>
                    {item.ready ? 'Ready' : item.enabled ? 'Setup' : 'Off'}
                  </span>
                </div>
                <p className="conn-card-summary">{item.statusSummary}</p>
                {available && item.authMethod === 'api_key' && (
                  <form
                    className="conn-key-row"
                    onSubmit={e => {
                      e.preventDefault();
                      void saveKey(item);
                    }}
                  >
                    <input
                      type="password"
                      autoComplete="off"
                      aria-label={`API key for ${item.label}`}
                      placeholder={item.vaultKeyPresent ? 'Key saved (paste to replace)' : 'Paste API key → Vault'}
                      value={keyDrafts[item.id] ?? ''}
                      disabled={isBusy}
                      onChange={e => setKeyDrafts(prev => ({ ...prev, [item.id]: e.target.value }))}
                    />
                    <button type="submit" className="ops-btn ops-btn--sm" disabled={isBusy || !(keyDrafts[item.id] ?? '').trim()}>
                      Save
                    </button>
                  </form>
                )}
                {item.loginCommand && !item.ready && (
                  <p className="conn-card-sub">Login: <code>{item.loginCommand}</code></p>
                )}
                {probe && (
                  <p className="conn-probe" data-ok={probe.ok ? 'true' : 'false'}>{probe.text}</p>
                )}
                {available && (
                  <div className="conn-actions">
                    <button type="button" className="ops-btn ops-btn--sm" disabled={isBusy} onClick={() => void toggleProvider(item)}>
                      {item.enabled ? 'Disable' : 'Enable'}
                    </button>
                    <button type="button" className="ops-btn ops-btn--sm" disabled={isBusy} onClick={() => void testProvider(item)}>
                      {isBusy ? 'Testing…' : 'Test'}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
          </ul>
        </BlurFade>
      )}
    </main>
  );
}
