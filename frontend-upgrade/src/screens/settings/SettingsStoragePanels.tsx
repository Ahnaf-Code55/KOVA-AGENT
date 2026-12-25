import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { LoadingSkeleton } from '../../UiStates';

export type SettingsPanelProps = {
  onNavigate: (page: string) => void;
};

type SecretBackendInfo = {
  backend: string;
  permissions: string;
  returnsValuesToRenderer: boolean;
  osKeychainAvailable: boolean;
  osKeychainBackend?: string | null;
};

type SecretMeta = {
  name: string;
  present: boolean;
  updatedAt: number;
  storage: string;
};

type CacheStats = {
  cacheDir: string;
  files: number;
  bytes: number;
};

const COMMON_SECRET_KEYS = [
  'relay_token',
  'SMTP_HOST',
  'SMTP_USER',
  'SMTP_PASS',
  'SMTP_FROM',
] as const;

const SECRET_NAME_RE = /^[A-Za-z0-9_.-]+$/;
const MAX_SECRET_NAME_LEN = 96;
const MAX_SECRET_BYTES = 16 * 1024;

function errorMessage(reason: unknown): string {
  if (reason instanceof Error && reason.message.trim()) return reason.message.trim();
  const text = String(reason ?? '').trim();
  return text || 'Request failed';
}

function formatStorageLabel(storage: string): string {
  if (storage === 'os-keychain') return 'OS keychain';
  if (storage === 'file-vault') return 'File vault';
  return storage || 'Unknown';
}

function formatUpdatedAt(timestampMs: number): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return 'Unknown';
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) return 'Unknown';
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function SecretVaultPanel(_props: SettingsPanelProps) {
  const available = isTauri();
  const requestIdRef = useRef(0);
  const mountedRef = useRef(true);
  const submitBtnRef = useRef<HTMLButtonElement | null>(null);
  const deleteTriggerRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const replaceCancelRef = useRef<HTMLButtonElement | null>(null);
  const deleteCancelRef = useRef<HTMLButtonElement | null>(null);

  const [loading, setLoading] = useState(available);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [backend, setBackend] = useState<SecretBackendInfo | null>(null);
  const [secrets, setSecrets] = useState<SecretMeta[] | null>(null);

  const [secretName, setSecretName] = useState('');
  const [secretValue, setSecretValue] = useState('');
  const [nameError, setNameError] = useState('');
  const [valueError, setValueError] = useState('');

  const [pendingReplace, setPendingReplace] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);

  const loadVault = useCallback(async (isInitial: boolean) => {
    if (!available) return;
    const reqId = ++requestIdRef.current;
    if (isInitial) setLoading(true);
    else setRefreshing(true);

    const [backendResult, listResult] = await Promise.allSettled([
      invoke<SecretBackendInfo>('secrets_backend_info'),
      invoke<SecretMeta[]>('secrets_list'),
    ]);

    if (!mountedRef.current || reqId !== requestIdRef.current) return;

    const errors: string[] = [];
    if (backendResult.status === 'fulfilled') {
      setBackend(backendResult.value);
    } else {
      errors.push(errorMessage(backendResult.reason));
    }

    if (listResult.status === 'fulfilled') {
      setSecrets(listResult.value);
    } else {
      errors.push(errorMessage(listResult.reason));
    }

    setError(errors.join('; '));
    setLoading(false);
    setRefreshing(false);
  }, [available]);

  useEffect(() => {
    mountedRef.current = true;
    if (available) {
      void loadVault(true);
    } else {
      setLoading(false);
    }
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
    };
  }, [available, loadVault]);

  useEffect(() => {
    if (pendingReplace !== null) {
      replaceCancelRef.current?.focus();
    }
  }, [pendingReplace]);

  useEffect(() => {
    if (pendingDelete !== null) {
      deleteCancelRef.current?.focus();
    }
  }, [pendingDelete]);

  useEffect(() => {
    if (pendingReplace === null && pendingDelete === null) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || busy) return;
      event.preventDefault();
      if (pendingDelete !== null) {
        const key = pendingDelete;
        setPendingDelete(null);
        deleteTriggerRefs.current[key]?.focus();
      } else if (pendingReplace !== null) {
        setPendingReplace(null);
        submitBtnRef.current?.focus();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingReplace, pendingDelete, busy]);

  function validateForm(): string | null {
    const trimmedName = secretName.trim();
    let nextNameError = '';
    if (!trimmedName) {
      nextNameError = 'Enter a secret name';
    } else if (trimmedName.length > MAX_SECRET_NAME_LEN || !SECRET_NAME_RE.test(trimmedName)) {
      nextNameError = 'Use up to 96 ASCII letters, digits, underscores, hyphens, or dots';
    }

    const byteLen = utf8ByteLength(secretValue);
    let nextValueError = '';
    if (byteLen === 0) {
      nextValueError = 'Enter a secret value';
    } else if (byteLen > MAX_SECRET_BYTES) {
      nextValueError = 'Secret value must be 16384 bytes or smaller';
    }

    setNameError(nextNameError);
    setValueError(nextValueError);
    return nextNameError || nextValueError ? null : trimmedName;
  }

  async function saveSecret(trimmedName: string) {
    if (!available || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    requestIdRef.current += 1;
    try {
      await invoke<SecretMeta>('secrets_set', { name: trimmedName, value: secretValue });
      setSecretValue('');
      setSecretName('');
      setPendingReplace(null);
      if (!mountedRef.current) return;
      setNotice(`Saved secret ${trimmedName}`);
      await loadVault(false);
    } catch (reason) {
      if (!mountedRef.current) return;
      setError(errorMessage(reason));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!available || busy) return;
    setNotice('');
    const trimmedName = validateForm();
    if (!trimmedName) return;

    const alreadyExists = Boolean(secrets?.some((entry) => entry.name === trimmedName));
    if (alreadyExists) {
      setPendingDelete(null);
      setPendingReplace(trimmedName);
      return;
    }

    void saveSecret(trimmedName);
  }

  async function handleConfirmDelete(name: string) {
    if (!available || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    requestIdRef.current += 1;
    try {
      await invoke<boolean>('secrets_delete', { name });
      if (!mountedRef.current) return;
      setPendingDelete(null);
      setNotice(`Deleted secret ${name}`);
      await loadVault(false);
    } catch (reason) {
      if (!mountedRef.current) return;
      setError(errorMessage(reason));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  if (!available) {
    return (
      <section className="sp-sheet" aria-labelledby="sp-heading-vault">
        <div className="sp-sheet-head">
          <div>
            <h2 id="sp-heading-vault">Secret vault</h2>
            <p>Store relay tokens and SMTP credentials outside config.json</p>
          </div>
        </div>
        <div className="sp-empty-inline" role="status">
          <strong>Desktop app required</strong>
          <p>Secret vault storage runs only inside the Tauri desktop app</p>
        </div>
      </section>
    );
  }

  return (
    <>
      <section className="sp-sheet" aria-labelledby="sp-heading-vault">
        <div className="sp-sheet-head">
          <div>
            <h2 id="sp-heading-vault">Secret vault</h2>
            <p>Raw secret values are never returned to the renderer</p>
          </div>
          <div className="sp-control-inline">
            <button
              type="button"
              className="sp-btn sp-btn--quiet"
              disabled={refreshing || busy || loading}
              onClick={() => {
                setNotice('');
                void loadVault(false);
              }}
            >
              {refreshing ? 'Refreshing' : 'Refresh'}
            </button>
          </div>
        </div>

        {loading ? (
          <div className="sp-inline-pad">
            <LoadingSkeleton label="Loading secret vault metadata" count={3} variant="row" />
          </div>
        ) : (
          <>
            {error && (
              <div className="sp-inline-pad">
                <div className="sp-banner sp-banner--error" role="alert" style={{ marginTop: 0 }}>
                  <span>{error}</span>
                </div>
              </div>
            )}

            {notice && (
              <div className="sp-inline-pad">
                <div className="sp-banner sp-banner--success" role="status" style={{ marginTop: 0 }}>
                  <span>{notice}</span>
                </div>
              </div>
            )}

            {backend && (
              <div className="sp-table-wrap">
                <table className="sp-kv-table">
                  <tbody>
                    <tr>
                      <th scope="row">Storage backend</th>
                      <td><span className="sp-mono">{backend.backend}</span></td>
                    </tr>
                    <tr>
                      <th scope="row">Permissions</th>
                      <td><span className="sp-mono">{backend.permissions}</span></td>
                    </tr>
                    <tr>
                      <th scope="row">OS keychain</th>
                      <td>
                        <div className="sp-control-inline">
                          <span className={backend.osKeychainAvailable ? 'sp-status-tag sp-status-tag--ok' : 'sp-status-tag sp-status-tag--warn'}>
                            {backend.osKeychainAvailable ? 'Available' : 'Unavailable'}
                          </span>
                          <span>
                            {backend.osKeychainAvailable && backend.osKeychainBackend
                              ? backend.osKeychainBackend
                              : 'Using file vault with local permissions'}
                          </span>
                        </div>
                      </td>
                    </tr>
                    <tr>
                      <th scope="row">Values to renderer</th>
                      <td>
                        <span className={backend.returnsValuesToRenderer ? 'sp-status-tag sp-status-tag--warn' : 'sp-status-tag sp-status-tag--ok'}>
                          {backend.returnsValuesToRenderer ? 'Allowed' : 'Never returned'}
                        </span>
                      </td>
                    </tr>
                    <tr>
                      <th scope="row">Common keys</th>
                      <td>
                        <div className="sp-control-inline">
                          {COMMON_SECRET_KEYS.map((key) => (
                            <code key={key} className="sp-mono">{key}</code>
                          ))}
                        </div>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>

      <section className="sp-sheet" aria-labelledby="sp-heading-vault-entries">
        <div className="sp-sheet-head">
          <div>
            <h2 id="sp-heading-vault-entries">Saved secrets</h2>
            <p>Metadata only, add a new key or replace an existing value</p>
          </div>
        </div>

        <form onSubmit={handleFormSubmit} noValidate>
          <div className="sp-form-grid sp-form-grid--top">
            <div className="sp-field">
              <label htmlFor="sp-vault-name">Secret name</label>
              <input
                id="sp-vault-name"
                className="sp-input sp-mono"
                type="text"
                autoComplete="off"
                spellCheck={false}
                maxLength={MAX_SECRET_NAME_LEN}
                placeholder="relay_token"
                value={secretName}
                disabled={busy || loading}
                aria-invalid={Boolean(nameError)}
                aria-describedby={nameError ? 'sp-vault-name-err' : undefined}
                onChange={(event) => {
                  setSecretName(event.target.value);
                  if (nameError) setNameError('');
                  if (pendingReplace !== null) setPendingReplace(null);
                }}
              />
              {nameError && (
                <p id="sp-vault-name-err" className="sp-field-error" role="alert">{nameError}</p>
              )}
            </div>

            <div className="sp-field">
              <label htmlFor="sp-vault-value">Secret value</label>
              <input
                id="sp-vault-value"
                className="sp-input"
                type="password"
                autoComplete="new-password"
                placeholder="Enter value"
                value={secretValue}
                disabled={busy || loading}
                aria-invalid={Boolean(valueError)}
                aria-describedby={valueError ? 'sp-vault-value-err' : undefined}
                onChange={(event) => {
                  setSecretValue(event.target.value);
                  if (valueError) setValueError('');
                  if (pendingReplace !== null) setPendingReplace(null);
                }}
              />
              {valueError && (
                <p id="sp-vault-value-err" className="sp-field-error" role="alert">{valueError}</p>
              )}
            </div>

            <div className="sp-field" style={{ justifyContent: 'flex-end' }}>
              <button
                ref={submitBtnRef}
                type="submit"
                className="sp-btn sp-btn--primary"
                disabled={busy || loading}
              >
                {busy && pendingDelete === null ? 'Saving' : 'Save secret'}
              </button>
            </div>
          </div>
        </form>

        {pendingReplace !== null && (
          <div className="sp-confirm" role="region" aria-label={`Confirm replace for ${pendingReplace}`}>
            <span>Replace existing secret <code className="sp-mono">{pendingReplace}</code>? The previous value will be overwritten</span>
            <div className="sp-confirm-actions">
              <button
                ref={replaceCancelRef}
                type="button"
                className="sp-btn"
                disabled={busy}
                onClick={() => {
                  setPendingReplace(null);
                  submitBtnRef.current?.focus();
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="sp-btn sp-btn--danger"
                disabled={busy}
                onClick={() => void saveSecret(pendingReplace)}
              >
                {busy ? 'Replacing' : 'Confirm replace'}
              </button>
            </div>
          </div>
        )}

        {loading ? (
          <div className="sp-inline-pad">
            <LoadingSkeleton label="Loading saved secrets" count={2} variant="row" />
          </div>
        ) : secrets === null ? (
          <div className="sp-empty-inline" role="status">
            <strong>Secret list unavailable</strong>
            <p>Refresh to retry reading vault metadata</p>
          </div>
        ) : secrets.length === 0 ? (
          <div className="sp-empty-inline" role="status">
            <strong>No saved secrets</strong>
            <p>Add a credential above to store it in the vault</p>
          </div>
        ) : (
          <>
            <div className="sp-table-wrap">
              <table className="sp-data-table">
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    <th scope="col">Storage</th>
                    <th scope="col">Updated</th>
                    <th scope="col">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {secrets.map((entry) => (
                    <tr key={entry.name}>
                      <td>
                        <div className="sp-control-inline">
                          <span className="sp-mono">{entry.name}</span>
                          {!entry.present && (
                            <span className="sp-status-tag sp-status-tag--warn">Empty</span>
                          )}
                        </div>
                      </td>
                      <td>{formatStorageLabel(entry.storage)}</td>
                      <td>{formatUpdatedAt(entry.updatedAt)}</td>
                      <td>
                        <button
                          ref={(el) => {
                            deleteTriggerRefs.current[entry.name] = el;
                          }}
                          type="button"
                          className="sp-btn sp-btn--danger"
                          disabled={busy}
                          onClick={() => {
                            setNotice('');
                            setPendingReplace(null);
                            setPendingDelete(entry.name);
                          }}
                        >
                          Delete
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {pendingDelete !== null && (
              <div className="sp-confirm" role="region" aria-label={`Confirm delete for ${pendingDelete}`}>
                <span>Delete secret <code className="sp-mono">{pendingDelete}</code>? Features using this key will stop working until it is saved again</span>
                <div className="sp-confirm-actions">
                  <button
                    ref={deleteCancelRef}
                    type="button"
                    className="sp-btn"
                    disabled={busy}
                    onClick={() => {
                      const key = pendingDelete;
                      setPendingDelete(null);
                      deleteTriggerRefs.current[key]?.focus();
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="sp-btn sp-btn--danger"
                    disabled={busy}
                    onClick={() => void handleConfirmDelete(pendingDelete)}
                  >
                    {busy ? 'Deleting' : 'Confirm delete'}
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </section>
    </>
  );
}

export function ContextCachePanel(_props: SettingsPanelProps) {
  const available = isTauri();
  const requestIdRef = useRef(0);
  const mountedRef = useRef(true);
  const clearTriggerRef = useRef<HTMLButtonElement | null>(null);
  const clearCancelRef = useRef<HTMLButtonElement | null>(null);

  const [loading, setLoading] = useState(available);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [stats, setStats] = useState<CacheStats | null>(null);

  const loadStats = useCallback(async (isInitial: boolean) => {
    if (!available) return;
    const reqId = ++requestIdRef.current;
    if (isInitial) setLoading(true);
    else setRefreshing(true);

    try {
      const next = await invoke<CacheStats>('ox_cache_stats');
      if (!mountedRef.current || reqId !== requestIdRef.current) return;
      setStats(next);
      setError('');
    } catch (reason) {
      if (!mountedRef.current || reqId !== requestIdRef.current) return;
      setError(errorMessage(reason));
    } finally {
      if (mountedRef.current && reqId === requestIdRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [available]);

  useEffect(() => {
    mountedRef.current = true;
    if (available) {
      void loadStats(true);
    } else {
      setLoading(false);
    }
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
    };
  }, [available, loadStats]);

  useEffect(() => {
    if (confirmClear) {
      clearCancelRef.current?.focus();
    }
  }, [confirmClear]);

  useEffect(() => {
    if (!confirmClear) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || busy) return;
      event.preventDefault();
      setConfirmClear(false);
      clearTriggerRef.current?.focus();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmClear, busy]);

  async function handleConfirmClear() {
    if (!available || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    requestIdRef.current += 1;
    try {
      const removed = await invoke<CacheStats>('ox_cache_clear');
      if (!mountedRef.current) return;
      setConfirmClear(false);
      setNotice(`Cleared ${removed.files} files (${formatBytes(removed.bytes)})`);
      await loadStats(false);
    } catch (reason) {
      if (!mountedRef.current) return;
      setError(errorMessage(reason));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  if (!available) {
    return (
      <section className="sp-sheet" aria-labelledby="sp-heading-cache">
        <div className="sp-sheet-head">
          <div>
            <h2 id="sp-heading-cache">Context cache</h2>
            <p>Cached repository maps and symbol indexes on local disk</p>
          </div>
        </div>
        <div className="sp-empty-inline" role="status">
          <strong>Desktop app required</strong>
          <p>Context cache stats and cleanup run only inside the Tauri desktop app</p>
        </div>
      </section>
    );
  }

  const cacheEmpty = stats !== null && stats.files === 0 && stats.bytes === 0;

  return (
    <section className="sp-sheet" aria-labelledby="sp-heading-cache">
      <div className="sp-sheet-head">
        <div>
          <h2 id="sp-heading-cache">Context cache</h2>
          <p>Cached repository maps and symbol indexes on local disk</p>
        </div>
        <div className="sp-control-inline">
          <button
            type="button"
            className="sp-btn sp-btn--quiet"
            disabled={refreshing || busy || loading}
            onClick={() => {
              setNotice('');
              void loadStats(false);
            }}
          >
            {refreshing ? 'Refreshing' : 'Refresh'}
          </button>
          <button
            ref={clearTriggerRef}
            type="button"
            className="sp-btn sp-btn--danger"
            disabled={busy || loading || refreshing || stats === null || cacheEmpty}
            onClick={() => {
              setNotice('');
              setConfirmClear(true);
            }}
          >
            Clear cache
          </button>
        </div>
      </div>

      {loading ? (
        <div className="sp-inline-pad">
          <LoadingSkeleton label="Loading context cache usage" count={3} variant="row" />
        </div>
      ) : (
        <>
          {error && (
            <div className="sp-inline-pad">
              <div className="sp-banner sp-banner--error" role="alert" style={{ marginTop: 0 }}>
                <span>{error}</span>
              </div>
            </div>
          )}

          {notice && (
            <div className="sp-inline-pad">
              <div className="sp-banner sp-banner--success" role="status" style={{ marginTop: 0 }}>
                <span>{notice}</span>
              </div>
            </div>
          )}

          {stats && (
            <div className="sp-table-wrap">
              <table className="sp-kv-table">
                <tbody>
                  <tr>
                    <th scope="row">Cache directory</th>
                    <td><span className="sp-mono">{stats.cacheDir || 'Not configured'}</span></td>
                  </tr>
                  <tr>
                    <th scope="row">Files</th>
                    <td>{stats.files}</td>
                  </tr>
                  <tr>
                    <th scope="row">Disk usage</th>
                    <td>{formatBytes(stats.bytes)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}

          {confirmClear && (
            <div className="sp-confirm" role="region" aria-label="Confirm clear context cache">
              <span>Clear cached repository maps and symbol indexes? JSON cache files will be rebuilt on demand</span>
              <div className="sp-confirm-actions">
                <button
                  ref={clearCancelRef}
                  type="button"
                  className="sp-btn"
                  disabled={busy}
                  onClick={() => {
                    setConfirmClear(false);
                    clearTriggerRef.current?.focus();
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="sp-btn sp-btn--danger"
                  disabled={busy}
                  onClick={() => void handleConfirmClear()}
                >
                  {busy ? 'Clearing' : 'Confirm clear'}
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
