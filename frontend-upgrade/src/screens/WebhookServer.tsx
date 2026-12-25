import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { createRequestGate } from '../governorEvals';
import {
  WEBHOOK_DEFAULT_PORT,
  WEBHOOK_MAX_SECRET_BYTES,
  formatWebhookPayload,
  formatWebhookTime,
  isWebhookEventRecord,
  mergeWebhookEvents,
  parseWebhookEventList,
  parseWebhookPortInput,
  parseWebhookSecretNames,
  parseWebhookServerStatus,
  webhookDateTime,
  webhookHookIdFromSecret,
  webhookPayloadPreview,
  webhookSecretNameForHook,
  webhookSecretValidationError,
} from '../webhooks';
import type { WebhookEventRecord, WebhookServerStatus } from '../webhooks';
import { Icon } from './work-icons';
import OpsPreviewGrid from './OpsPreviewGrid';
import './diagnostics.css';
import './ops.css';
import './ops-v1.css';
import './webhook.css';

type Workspace = 'company' | 'personal';

/** Dedicated Webhook server screen for the local ingress listener and inbound event buffer. */
export default function WebhookServer({
  workspace,
  workspaceId,
}: {
  workspace: Workspace;
  workspaceId: string | null;
}) {
  const available = isTauri();
  const [status, setStatus] = useState<WebhookServerStatus | null>(null);
  const [statusError, setStatusError] = useState('');
  const [statusLoading, setStatusLoading] = useState(false);
  const [events, setEvents] = useState<WebhookEventRecord[] | null>(null);
  const [eventsError, setEventsError] = useState('');
  const [eventsLoading, setEventsLoading] = useState(false);
  const [secretKeys, setSecretKeys] = useState<string[] | null>(null);
  const [secretsError, setSecretsError] = useState('');
  const [secretsLoading, setSecretsLoading] = useState(false);
  const [listenerError, setListenerError] = useState('');
  const [busyAction, setBusyAction] = useState<'start' | 'stop' | null>(null);
  const [actionError, setActionError] = useState('');
  const [actionMessage, setActionMessage] = useState('');
  const [portInput, setPortInput] = useState('');
  const [hookId, setHookId] = useState('');
  const [secretValue, setSecretValue] = useState('');
  const [savingSecret, setSavingSecret] = useState(false);
  const [secretError, setSecretError] = useState('');
  const [secretNotice, setSecretNotice] = useState('');
  const [statusRevision, setStatusRevision] = useState(0);
  const [eventsRevision, setEventsRevision] = useState(0);
  const [secretsRevision, setSecretsRevision] = useState(0);

  const statusGate = useRef(createRequestGate());
  const eventsGate = useRef(createRequestGate());
  const secretsGate = useRef(createRequestGate());
  const actionBusyRef = useRef(false);
  const secretBusyRef = useRef(false);
  const lastActionRef = useRef<{ action: 'start' | 'stop'; port: number | null } | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    if (!available || !workspaceId) return;
    const gate = statusGate.current;
    const token = gate.next();
    setStatusLoading(true);
    setStatusError('');
    invoke<unknown>('webhook_server_status').then((result) => {
      if (!gate.isCurrent(token)) return;
      setStatus(parseWebhookServerStatus(result));
    }).catch((reason) => {
      if (gate.isCurrent(token)) setStatusError(String(reason));
    }).finally(() => {
      if (gate.isCurrent(token)) setStatusLoading(false);
    });
    return () => { gate.invalidate(); };
  }, [available, workspaceId, statusRevision]);

  useEffect(() => {
    if (!available || !workspaceId) return;
    const gate = eventsGate.current;
    const token = gate.next();
    setEventsLoading(true);
    setEventsError('');
    invoke<unknown>('webhook_events_list').then((result) => {
      if (!gate.isCurrent(token)) return;
      const loaded = parseWebhookEventList(result);
      setEvents((current) => mergeWebhookEvents(current ?? [], loaded));
    }).catch((reason) => {
      if (gate.isCurrent(token)) setEventsError(String(reason));
    }).finally(() => {
      if (gate.isCurrent(token)) setEventsLoading(false);
    });
    return () => { gate.invalidate(); };
  }, [available, workspaceId, eventsRevision]);

  useEffect(() => {
    if (!available || !workspaceId) return;
    const gate = secretsGate.current;
    const token = gate.next();
    setSecretsLoading(true);
    setSecretsError('');
    invoke<unknown>('secrets_list').then((result) => {
      if (!gate.isCurrent(token)) return;
      setSecretKeys(parseWebhookSecretNames(result));
    }).catch((reason) => {
      if (gate.isCurrent(token)) setSecretsError(String(reason));
    }).finally(() => {
      if (gate.isCurrent(token)) setSecretsLoading(false);
    });
    return () => { gate.invalidate(); };
  }, [available, workspaceId, secretsRevision]);

  useEffect(() => {
    if (!available || !workspaceId) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    setListenerError('');
    listen<unknown>('webhook:inbound', (event) => {
      if (disposed) return;
      const record = event.payload;
      if (!isWebhookEventRecord(record)) {
        setListenerError('An invalid webhook event was received and ignored.');
        return;
      }
      setEvents((current) => mergeWebhookEvents(current ?? [], [record]));
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    }).catch((reason) => {
      if (!disposed) setListenerError(String(reason));
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [available, workspaceId]);

  useEffect(() => () => {
    mountedRef.current = false;
    statusGate.current.invalidate();
    eventsGate.current.invalidate();
    secretsGate.current.invalidate();
  }, []);

  const loading = available && Boolean(workspaceId) && (statusLoading || eventsLoading || secretsLoading
    || ((status === null && !statusError) || (events === null && !eventsError)
      || (secretKeys === null && !secretsError)));

  function refreshAll() {
    if (!available) return;
    setActionError('');
    setActionMessage('');
    setStatusRevision((value) => value + 1);
    setEventsRevision((value) => value + 1);
    setSecretsRevision((value) => value + 1);
  }

  async function runAction(action: 'start' | 'stop', portOverride?: number | null) {
    if (!available || actionBusyRef.current) return;
    let port: number | null = null;
    if (action === 'start' && portOverride === undefined) {
      const parsed = parseWebhookPortInput(portInput);
      if (parsed.error) {
        lastActionRef.current = null;
        setActionMessage('');
        setActionError(parsed.error);
        return;
      }
      port = parsed.port;
    } else if (action === 'start') {
      port = portOverride ?? null;
    }
    actionBusyRef.current = true;
    setBusyAction(action);
    setActionError('');
    setActionMessage('');
    lastActionRef.current = { action, port };
    try {
      const result = action === 'start'
        ? await invoke<unknown>('webhook_server_start', { port })
        : await invoke<unknown>('webhook_server_stop');
      if (!mountedRef.current) return;
      const nextStatus = parseWebhookServerStatus(result);
      setStatus(nextStatus);
      setStatusError('');
      setActionMessage(action === 'start'
        ? `Webhook server started at ${nextStatus.url}.`
        : 'Webhook server stopped.');
      lastActionRef.current = null;
    } catch (reason) {
      if (!mountedRef.current) return;
      setActionError(action === 'start'
        ? `Could not start the webhook server: ${String(reason)}`
        : `Could not stop the webhook server: ${String(reason)}`);
    } finally {
      actionBusyRef.current = false;
      if (mountedRef.current) setBusyAction(null);
    }
  }

  async function saveHookSecret(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!available || secretBusyRef.current) return;
    const id = hookId.trim();
    const validation = webhookSecretValidationError(id, secretValue);
    if (validation) {
      setSecretNotice('');
      setSecretError(validation);
      return;
    }
    secretBusyRef.current = true;
    setSavingSecret(true);
    setSecretError('');
    setSecretNotice('');
    try {
      await invoke<unknown>('secrets_set', {
        name: webhookSecretNameForHook(id),
        value: secretValue,
      });
      if (!mountedRef.current) return;
      setSecretValue('');
      setSecretNotice(`Saved webhook secret for ${id} in the Vault (key ${webhookSecretNameForHook(id)}).`);
      setSecretsRevision((value) => value + 1);
    } catch (reason) {
      if (mountedRef.current) setSecretError(`Could not save the hook secret: ${String(reason)}`);
    } finally {
      secretBusyRef.current = false;
      if (mountedRef.current) setSavingSecret(false);
    }
  }

  return <main className="kova-diagnostics kova-ops ops-v1 webhook-screen">
    <header>
      <div>
        <span className="ops-eyebrow">Operations · Local ingress</span>
        <h1>Webhook server</h1>
        <p>
          {workspace === 'company' ? 'Company workspace' : 'Personal workspace'} — local loopback webhook listener, hook secrets, and inbound events.
        </p>
      </div>
      <button type="button" className="ops-btn" disabled={!available || loading} onClick={refreshAll}>
        <Icon name="activity" size={15} />
        {loading ? 'Refreshing…' : 'Refresh'}
      </button>
    </header>

    {!available
      ? <OpsPreviewGrid
          message="Open the Tauri desktop app to start the loopback webhook listener and manage hook secrets."
          capabilities={[
            { icon: 'branch', title: 'Loopback HTTP listener', description: 'Bind strictly to 127.0.0.1 with configurable port and live start/stop control.', command: 'webhook_server_start' },
            { icon: 'shield', title: 'Write-only hook secrets', description: 'Store webhook_<hookId> secrets in the Vault for x-md-webhook-secret validation.', command: 'secrets_set' },
            { icon: 'activity', title: 'Inbound event buffer', description: 'Inspect up to 100 recent inbound webhook payloads with expandable JSON.', command: 'webhook_events_list' },
          ]}
        />
      : !workspaceId
        ? <p role="status" className="ops-notice">Connect a workspace in Workspace settings to manage the local webhook server.</p>
        : <>
          <section className="kova-ops-panel" aria-labelledby="webhook-status-heading">
            <div className="kova-ops-head">
              <h2 id="webhook-status-heading">Server status</h2>
              <span className="kova-ops-badge" data-state={status ? (status.running ? 'available' : 'stopped') : 'half_open'}>
                {status ? (status.running ? 'Running' : 'Stopped') : statusError ? 'Unavailable' : 'Checking'}
              </span>
            </div>
            {statusError && <div className="ops-alert" role="alert">
              <span>Could not load webhook server status. {statusError}</span>
              <button type="button" className="ops-btn ops-btn--sm" onClick={() => setStatusRevision((value) => value + 1)} disabled={statusLoading}>Retry status</button>
            </div>}
            {statusLoading && !status ? <div className="ops-loading" role="status">
              <p className="ops-loading-label">Loading webhook server status…</p>
              <div className="ops-status-strip" aria-hidden="true">
                {[0, 1, 2, 3].map((item) => <span className="ops-skeleton ops-skeleton--card" key={item} />)}
              </div>
            </div> : status ? <>
              <div className="ops-status-strip">
                <div className="ops-stat">
                  <span className="ops-stat-label">State</span>
                  <strong>{status.running ? 'Listening' : 'Stopped'}</strong>
                  <small>{status.running ? 'Accepting local webhook requests' : 'Start the server to accept hooks'}</small>
                </div>
                <div className="ops-stat">
                  <span className="ops-stat-label">Endpoint</span>
                  <div className="ops-stat-row">
                    <span className="ops-stat-value">{status.url}</span>
                  </div>
                  <small>POST /hooks/&lt;hookId&gt; · GET /health</small>
                </div>
                <div className="ops-stat">
                  <span className="ops-stat-label">Port</span>
                  <strong>{status.port}</strong>
                  <small>Bound to loopback 127.0.0.1</small>
                </div>
                <div className="ops-stat">
                  <span className="ops-stat-label">Events</span>
                  <strong>{events?.length ?? status.eventCount}</strong>
                  <small>Buffered inbound events · max 100</small>
                </div>
              </div>
              <div className="wh-controls">
                <div className="kova-ops-field wh-port-field">
                  <label htmlFor="webhook-port">Port (optional)</label>
                  <input id="webhook-port" type="number" min={1024} max={65535} inputMode="numeric"
                    placeholder={String(WEBHOOK_DEFAULT_PORT)} value={portInput}
                    disabled={!!busyAction || status.running}
                    onChange={(event) => { setPortInput(event.target.value); setActionError(''); }} />
                  <span className="ops-hint">Blank uses the backend default ({WEBHOOK_DEFAULT_PORT}). Loopback only.</span>
                </div>
                <div className="wh-action-row">
                  {status.running
                    ? <button type="button" className="ops-btn" disabled={!!busyAction} onClick={() => void runAction('stop')}>
                      <Icon name="close" size={14} />
                      {busyAction === 'stop' ? 'Stopping…' : 'Stop server'}
                    </button>
                    : <button type="button" className="kova-ops-primary" disabled={!!busyAction} onClick={() => void runAction('start')}>
                      <Icon name="play" size={14} />
                      {busyAction === 'start' ? 'Starting…' : 'Start server'}
                    </button>}
                  <span className="ops-hint">
                    {status.running
                      ? 'Stopping closes the listener; buffered events stay visible until the app exits.'
                      : 'Binds 127.0.0.1 only. Save a hook secret below before sending hooks.'}
                  </span>
                </div>
              </div>
            </> : null}
            {actionError && <div className="ops-alert" role="alert">
              <span>{actionError}</span>
              {lastActionRef.current && <button type="button" className="ops-btn ops-btn--sm" disabled={!!busyAction}
                onClick={() => {
                  const last = lastActionRef.current;
                  if (last) void runAction(last.action, last.port);
                }}>
                Retry {lastActionRef.current.action}
              </button>}
            </div>}
            {actionMessage && <p className="ops-success" role="status">{actionMessage}</p>}
          </section>

          <div className="wh-grid">
            <section className="kova-ops-panel wh-secret-panel" aria-labelledby="webhook-secret-heading">
              <div className="kova-ops-head">
                <h2 id="webhook-secret-heading">Hook secrets</h2>
                <span className="kova-ops-meta">Vault key · webhook_&lt;hookId&gt;</span>
              </div>
              <p className="kova-ops-meta">
                Inbound <code>POST /hooks/&lt;hookId&gt;</code> requests must send header <code>x-md-webhook-secret</code> matching
                the Vault entry <code>webhook_&lt;hookId&gt;</code>. Values are write-only and never shown here.
              </p>
              <form className="kova-ops-form" onSubmit={saveHookSecret} noValidate>
                <div className="kova-ops-field">
                  <label htmlFor="webhook-hook-id">Hook ID</label>
                  <input id="webhook-hook-id" value={hookId} maxLength={128} placeholder="smoke-test" autoComplete="off"
                    disabled={savingSecret}
                    onChange={(event) => { setHookId(event.target.value); setSecretError(''); setSecretNotice(''); }} />
                  <span className="ops-hint">Letters, numbers, hyphens or underscores (1-128).</span>
                </div>
                <div className="kova-ops-field">
                  <label htmlFor="webhook-secret-value">Secret value</label>
                  <input id="webhook-secret-value" type="password" value={secretValue} maxLength={WEBHOOK_MAX_SECRET_BYTES}
                    placeholder="Paste hook secret" autoComplete="new-password" disabled={savingSecret}
                    onChange={(event) => { setSecretValue(event.target.value); setSecretError(''); setSecretNotice(''); }} />
                  <span className="ops-hint">Saved to the Vault and never displayed again.</span>
                </div>
                <div className="kova-ops-row">
                  <button type="submit" className="kova-ops-primary" disabled={savingSecret || !hookId.trim() || !secretValue}>
                    <Icon name="shield" size={14} />
                    {savingSecret ? 'Saving…' : 'Save hook secret'}
                  </button>
                </div>
              </form>
              {secretError && <div className="ops-alert" role="alert"><span>{secretError}</span></div>}
              {secretNotice && <p className="ops-success" role="status">{secretNotice}</p>}
              <div className="wh-secret-list">
                <div className="kova-ops-head">
                  <h3 className="ops-subheading">Configured hook secrets</h3>
                  <span className="kova-ops-meta">{secretKeys ? `${secretKeys.length} configured` : '—'}</span>
                </div>
                {secretsError ? <div className="ops-alert" role="alert">
                  <span>Could not load Vault metadata. {secretsError}</span>
                  <button type="button" className="ops-btn ops-btn--sm" onClick={() => setSecretsRevision((value) => value + 1)} disabled={secretsLoading}>Retry secrets</button>
                </div>
                  : secretsLoading || (secretKeys === null && !secretsError) ? <div className="ops-loading" role="status">
                    <p className="ops-loading-label">Loading hook secrets…</p>
                    <div className="ops-skeleton-stack" aria-hidden="true">
                      <span className="ops-skeleton ops-skeleton--row" />
                      <span className="ops-skeleton ops-skeleton--row" />
                    </div>
                  </div>
                  : secretKeys && secretKeys.length ? <ul className="wh-secret-chips">{secretKeys.map((key) => {
                    const hook = webhookHookIdFromSecret(key);
                    return <li key={key}>
                      <span className="ops-code-chip">{key}</span>
                      {hook && <span className="ops-hint">hook {hook}</span>}
                    </li>;
                  })}</ul>
                  : <p className="kova-ops-meta">No webhook_* secrets are stored in the Vault yet. Save one above before sending webhook requests.</p>}
              </div>
            </section>

            <section className="kova-ops-panel wh-events-panel" aria-labelledby="webhook-events-heading">
              <div className="kova-ops-head">
                <h2 id="webhook-events-heading">Inbound events</h2>
                <span className="kova-ops-meta">{events?.length ?? 0} shown · newest first</span>
              </div>
              {listenerError && <div className="ops-alert" role="alert">
                <span>Live updates unavailable. {listenerError}</span>
              </div>}
              {eventsError && <div className="ops-alert" role="alert">
                <span>Could not load webhook events. {eventsError}</span>
                <button type="button" className="ops-btn ops-btn--sm" onClick={() => setEventsRevision((value) => value + 1)} disabled={eventsLoading}>Retry events</button>
              </div>}
              {eventsLoading || (events === null && !eventsError) ? <div className="ops-loading" role="status">
                <p className="ops-loading-label">Loading webhook events…</p>
                <div className="ops-skeleton-stack" aria-hidden="true">
                  <span className="ops-skeleton ops-skeleton--row" />
                  <span className="ops-skeleton ops-skeleton--row" />
                  <span className="ops-skeleton ops-skeleton--row" />
                </div>
              </div>
                : events && events.length ? <ul className="kova-ops-list wh-event-list">{events.map((event) => <li key={event.id} className="wh-event">
                  <div className="wh-event-head">
                    <div className="wh-event-title">
                      <span className="wh-hook-chip"><span aria-hidden="true">#</span>{event.hookId}</span>
                      <span className="kova-ops-badge" data-state="available">Inbound</span>
                    </div>
                    <time dateTime={webhookDateTime(event.receivedAt)}>{formatWebhookTime(event.receivedAt)}</time>
                  </div>
                  <p className="kova-ops-meta">
                    <span>Event ID: <code>{event.id}</code></span>
                    <span className="wh-payload-preview">{webhookPayloadPreview(event.payload)}</span>
                  </p>
                  <details className="wh-payload">
                    <summary>View payload</summary>
                    <pre>{formatWebhookPayload(event.payload)}</pre>
                  </details>
                </li>)}</ul>
                : <div className="ops-empty">
                  <Icon name="send" size={20} />
                  <div>
                    <strong>No webhook events yet.</strong>
                    <p>Accepted <code>POST /hooks/&lt;hookId&gt;</code> requests appear here with their timestamp and payload.</p>
                  </div>
                </div>}
            </section>
          </div>
        </>}
  </main>;
}
