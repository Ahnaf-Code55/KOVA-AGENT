// KOVA WORK Companion v0.2 — MV3 background service worker + live loopback bridge
// - Talks strictly to loopback http://127.0.0.1:<port> (port >= 1024).
// - Stores bearer token strictly in chrome.storage.session (memory only).
// - Executes fixed, structured DOM actions (zero eval / zero remote code).

export const DEFAULT_BASE_URL = 'http://127.0.0.1:48129';
export const POLL_BACKOFF_STEPS_MS = [900, 2000, 5000, 15000, 30000];
export const POLL_ALARM_NAME = 'kova-extension-poll-wake';
export const MAX_FILL_VALUE_LENGTH = 8000;
export const FETCH_TIMEOUT_SHORT_MS = 5000;
export const FETCH_TIMEOUT_SEND_MS = 15000;
export const RESULT_POST_MAX_RETRIES = 2;
export const RESULT_POST_RETRY_DELAYS_MS = [250, 750];

const LOOPBACK_URL_RE = /^http:\/\/127\.0\.0\.1:(\d+)\/?$/;
const SENSITIVE_QUERY_PARAMS = new Set([
  'code',
  'token',
  'state',
  'key',
  'secret',
  'access_token',
  'refresh_token',
  'id_token',
  'api_key',
  'apikey',
  'client_secret',
]);

let pollTimer = null;
let pollBusy = false;
let pollPaused = false;
let pollFailureCount = 0;
let pollConfigGen = 0;
let lastPollState = 'idle';

export function isLoopbackUrl(raw) {
  if (typeof raw !== 'string') return false;
  const match = LOOPBACK_URL_RE.exec(raw);
  if (!match) return false;
  const portStr = match[1];
  const port = Number(portStr);
  if (!Number.isInteger(port) || String(port) !== portStr || port < 1024 || port > 65535) {
    return false;
  }
  try {
    const u = new URL(raw);
    return (
      u.protocol === 'http:' &&
      u.hostname === '127.0.0.1' &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash &&
      u.pathname === '/' &&
      Number(u.port) === port
    );
  } catch {
    return false;
  }
}

export function isSafeHttpUrl(raw) {
  try {
    const u = new URL(raw);
    return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password;
  } catch {
    return false;
  }
}

export function nextPollDelayMs(failureCount, jitterRandom = Math.random) {
  const count = Number.isFinite(failureCount) ? Math.max(0, Math.floor(failureCount)) : 0;
  const idx = Math.min(POLL_BACKOFF_STEPS_MS.length - 1, count);
  const base = POLL_BACKOFF_STEPS_MS[idx];
  if (count === 0) return base;
  const rand = Number.isFinite(jitterRandom) ? jitterRandom : jitterRandom();
  const clamped = Math.max(0, Math.min(1, Number(rand)));
  const factor = 0.85 + 0.3 * clamped;
  return Math.round(base * factor);
}

export function isAuthFailureStatus(status) {
  return status === 401 || status === 403;
}

export function redactSensitiveUrl(raw) {
  if (typeof raw !== 'string' || !raw) return raw ?? '';
  let u;
  try {
    u = new URL(raw);
  } catch {
    return raw;
  }
  if (!u.search) return raw;
  let changed = false;
  const keys = [...new Set(u.searchParams.keys())];
  for (const k of keys) {
    if (SENSITIVE_QUERY_PARAMS.has(k.toLowerCase())) {
      u.searchParams.set(k, 'REDACTED');
      changed = true;
    }
  }
  return changed ? u.toString() : raw;
}

export function escapeUntrustedText(value) {
  return String(value ?? '').replace(/<(\s*\/?\s*untrusted_browser_data\b)/gi, '&lt;$1');
}

export function frameUntrustedBrowserData(text, meta = {}) {
  const lines = [];
  if (meta?.title) lines.push(`Title: ${escapeUntrustedText(meta.title)}`);
  if (meta?.url) lines.push(`URL: ${escapeUntrustedText(meta.url)}`);
  const body = escapeUntrustedText(text);
  if (body) lines.push(body);
  return `<untrusted_browser_data>\n${lines.join('\n')}\n</untrusted_browser_data>`;
}

export function resolveDomActionOutcome(result) {
  const ok = Boolean(result?.ok);
  const error = ok ? null : (result?.error ?? null);
  return { ok, result: result ?? null, error };
}

function defaultSleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function setExtensionError(message) {
  const text = String(message || 'Extension error');
  try {
    await chrome.storage?.session?.set?.({
      lastError: { message: text, at: Date.now() },
    });
  } catch {
    // Ignore storage errors when surfacing status.
  }
  try {
    await chrome.action?.setBadgeBackgroundColor?.({ color: '#d93025' });
    await chrome.action?.setBadgeText?.({ text: '!' });
  } catch {
    // Badge API may be unavailable in tests/headless contexts.
  }
}

async function clearExtensionError() {
  try {
    await chrome.storage?.session?.remove?.('lastError');
  } catch {
    // Ignore storage errors when clearing status.
  }
  try {
    await chrome.action?.setBadgeText?.({ text: '' });
  } catch {
    // Badge API may be unavailable in tests/headless contexts.
  }
}

async function setPollStatus(status) {
  lastPollState = status?.state || 'idle';
  try {
    await chrome.storage?.session?.set?.({ pollStatus: status });
  } catch {
    // Ignore storage errors when recording poll status.
  }
}

async function getConfig() {
  const local = await chrome.storage.local.get({
    daemonUrl: DEFAULT_BASE_URL,
    workspaceId: 'company',
    provider: 'openrouter-api',
    model: 'anthropic/claude-sonnet-4',
    repoCwd: '',
    liveControl: false,
  });
  const session = await chrome.storage.session.get({ bearerToken: '' });
  const baseUrl = isLoopbackUrl(local.daemonUrl) ? local.daemonUrl.replace(/\/+$/, '') : DEFAULT_BASE_URL;
  return {
    baseUrl,
    workspaceId: local.workspaceId || 'company',
    provider: local.provider || 'openrouter-api',
    model: local.model || 'anthropic/claude-sonnet-4',
    repoCwd: local.repoCwd || '',
    liveControl: Boolean(local.liveControl),
    token: session.bearerToken || '',
  };
}

async function checkDaemonHealth() {
  const { baseUrl } = await getConfig();
  try {
    const res = await fetch(`${baseUrl}/health`, {
      method: 'GET',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_SHORT_MS),
    });
    return { ok: res.ok, baseUrl, status: res.status };
  } catch (err) {
    return { ok: false, baseUrl, error: String(err) };
  }
}

async function extractActiveTabSnapshot(tabId) {
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      const sel = window.getSelection?.()?.toString?.() ?? '';
      const rawText = (document.body?.innerText || '').replace(/\s+\n/g, '\n').trim();
      const inputs = [...document.querySelectorAll('input, textarea, select, button')]
        .slice(0, 30)
        .map(el => ({
          tag: el.tagName.toLowerCase(),
          type: el.getAttribute('type') || '',
          name: el.getAttribute('name') || '',
          id: el.id || '',
          text: (el.innerText || el.getAttribute('placeholder') || el.getAttribute('aria-label') || '').trim().slice(0, 60),
        }));
      return {
        url: location.href,
        title: document.title,
        selection: sel.slice(0, 4000),
        text: rawText.slice(0, 14000),
        controls: inputs,
      };
    },
  });
  return res?.result ?? null;
}

async function runDomAction(tabId, action) {
  if (!action || typeof action !== 'object') throw new Error('Invalid action');
  if (action.kind === 'open_tab') {
    if (typeof action.url !== 'string' || !isSafeHttpUrl(action.url)) {
      throw new Error('Only safe http/https URLs are allowed');
    }
    const created = await chrome.tabs.create({ url: action.url, active: true });
    return { ok: true, tabId: created.id, url: action.url };
  }
  if (action.kind === 'click' && typeof action.selector === 'string') {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      args: [action.selector],
      func: selector => {
        const el = document.querySelector(selector);
        if (!el) return { ok: false, error: `No element matches ${selector}` };
        el.click();
        return { ok: true, tag: el.tagName.toLowerCase() };
      },
    });
    return res?.result;
  }
  if (action.kind === 'fill' && typeof action.selector === 'string' && typeof action.value === 'string') {
    if (action.value.length > MAX_FILL_VALUE_LENGTH) {
      return { ok: false, error: `Fill value exceeds maximum length (${MAX_FILL_VALUE_LENGTH} chars)` };
    }
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      args: [action.selector, action.value],
      func: (selector, value) => {
        const el = document.querySelector(selector);
        if (!el || !('value' in el)) return { ok: false, error: `No fillable element matches ${selector}` };
        const inputType = (el.getAttribute('type') || el.type || '').toLowerCase();
        if (el.tagName.toLowerCase() === 'input' && inputType === 'password') {
          return { ok: false, error: 'Refusing to fill password input' };
        }
        el.focus();
        el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true };
      },
    });
    return res?.result;
  }
  if (action.kind === 'scroll') {
    const dy = Number.isFinite(action.dy) ? Math.max(-4000, Math.min(4000, action.dy)) : 600;
    await chrome.scripting.executeScript({
      target: { tabId },
      args: [dy],
      func: amount => window.scrollBy({ top: amount, behavior: 'smooth' }),
    });
    return { ok: true, dy };
  }
  throw new Error(`Unsupported DOM action: ${String(action.kind)}`);
}

export async function postBridgeResult(
  cfg,
  payload,
  {
    fetchImpl = fetch,
    sleepImpl = defaultSleep,
    onFailure = setExtensionError,
  } = {},
) {
  let lastFailure = null;
  let attempts = 0;
  for (let attempt = 0; attempt <= RESULT_POST_MAX_RETRIES; attempt += 1) {
    attempts = attempt + 1;
    try {
      const res = await fetchImpl(`${cfg.baseUrl}/v1/extension/result`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.token}`,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_SHORT_MS),
      });
      if (res.ok) {
        return { ok: true, status: res.status, attempts };
      }
      lastFailure = `HTTP ${res.status}`;
      if (isAuthFailureStatus(res.status)) {
        break;
      }
    } catch (err) {
      lastFailure = String(err);
    }
    if (attempt < RESULT_POST_MAX_RETRIES) {
      const waitMs = RESULT_POST_RETRY_DELAYS_MS[attempt] ?? RESULT_POST_RETRY_DELAYS_MS[RESULT_POST_RETRY_DELAYS_MS.length - 1];
      await sleepImpl(waitMs);
    }
  }
  const message = `Failed to report extension result for job ${payload?.id}: ${lastFailure || 'unknown error'}`;
  console.warn('[KOVA Companion]', message);
  if (onFailure) {
    await onFailure(message);
  }
  return { ok: false, error: message, attempts };
}

async function handleBridgeJob(job, cfg) {
  let ok = false;
  let result = null;
  let error = null;
  try {
    if (job.action === 'list_tabs') {
      const tabs = await chrome.tabs.query({});
      result = tabs.map(t => ({
        id: t.id,
        title: t.title,
        url: redactSensitiveUrl(t.url),
        active: t.active,
      }));
      ok = true;
    } else if (job.action === 'snapshot') {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) throw new Error('No active tab');
      result = await extractActiveTabSnapshot(tab.id);
      ok = true;
    } else if (job.action === 'dom_action') {
      let actionResult;
      if (job.args?.kind === 'open_tab') {
        actionResult = await runDomAction(0, job.args);
      } else {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id) throw new Error('No active tab');
        actionResult = await runDomAction(tab.id, job.args);
      }
      const outcome = resolveDomActionOutcome(actionResult);
      ok = outcome.ok;
      result = outcome.result;
      error = outcome.error;
    } else {
      throw new Error(`Unknown job action: ${job.action}`);
    }
  } catch (err) {
    ok = false;
    error = String(err);
  }
  await postBridgeResult(cfg, { id: job.id, ok, result, error });
}

function scheduleNextPoll(delayMs = nextPollDelayMs(pollFailureCount)) {
  if (pollTimer !== null) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  pollTimer = setTimeout(() => {
    pollTimer = null;
    void pollLoopTick();
  }, Math.max(0, delayMs));
}

function ensurePollAlarm() {
  try {
    chrome.alarms?.create?.(POLL_ALARM_NAME, { periodInMinutes: 1 });
  } catch {
    // Alarms API unavailable.
  }
}

async function pollLoopTick() {
  if (pollBusy || pollPaused) return;
  pollBusy = true;
  const gen = pollConfigGen;
  let nextDelay = POLL_BACKOFF_STEPS_MS[0];
  let shouldSchedule = true;
  try {
    const cfg = await getConfig();
    if (gen !== pollConfigGen) return;
    if (!cfg.token || !cfg.liveControl) {
      pollFailureCount = 0;
      shouldSchedule = false;
      if (lastPollState !== 'idle') {
        await setPollStatus({ state: 'idle', updatedAt: Date.now() });
      }
      return;
    }
    const res = await fetch(`${cfg.baseUrl}/v1/extension/poll`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${cfg.token}` },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_SHORT_MS),
    });
    if (gen !== pollConfigGen) return;
    if (isAuthFailureStatus(res.status)) {
      pollPaused = true;
      pollFailureCount = 0;
      shouldSchedule = false;
      const msg = `Polling paused (HTTP ${res.status}). Update bearer token or settings to resume.`;
      await setPollStatus({ state: 'paused_auth', status: res.status, message: msg, updatedAt: Date.now() });
      await setExtensionError(msg);
      return;
    }
    if (!res.ok) {
      pollFailureCount += 1;
      nextDelay = nextPollDelayMs(pollFailureCount);
      await setPollStatus({
        state: 'error',
        status: res.status,
        failures: pollFailureCount,
        message: `Daemon poll returned HTTP ${res.status}.`,
        updatedAt: Date.now(),
      });
      return;
    }
    const data = await res.json().catch(() => ({}));
    if (gen !== pollConfigGen) return;
    if (pollFailureCount > 0 || lastPollState !== 'connected') {
      pollFailureCount = 0;
      await setPollStatus({ state: 'connected', updatedAt: Date.now() });
    }
    if (data?.job?.id) {
      await handleBridgeJob(data.job, cfg);
    }
    nextDelay = nextPollDelayMs(0);
  } catch (err) {
    if (gen !== pollConfigGen) return;
    pollFailureCount += 1;
    nextDelay = nextPollDelayMs(pollFailureCount);
    await setPollStatus({
      state: 'offline',
      failures: pollFailureCount,
      message: `Daemon unreachable (${String(err)}).`,
      updatedAt: Date.now(),
    });
  } finally {
    pollBusy = false;
    if (gen !== pollConfigGen) {
      scheduleNextPoll(0);
    } else if (shouldSchedule && !pollPaused) {
      scheduleNextPoll(nextDelay);
    }
  }
}

function resumePolling() {
  pollConfigGen += 1;
  pollPaused = false;
  pollFailureCount = 0;
  scheduleNextPoll(0);
}

async function sendToKova(prompt) {
  const { baseUrl, token, workspaceId, provider, model, repoCwd } = await getConfig();
  if (!token) {
    return { ok: false, error: 'Save your daemon bearer token first.' };
  }
  try {
    const res = await fetch(`${baseUrl}/v1/runs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        workspaceId,
        provider,
        model,
        repoCwd,
        prompt: String(prompt).slice(0, 24000),
      }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_SEND_MS),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      return { ok: false, error: err.error || `Daemon returned HTTP ${res.status}` };
    }
    const data = await res.json().catch(() => ({}));
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

const hasChromeRuntime =
  typeof chrome !== 'undefined' &&
  Boolean(chrome.runtime?.onMessage) &&
  Boolean(chrome.storage?.local) &&
  Boolean(chrome.storage?.session);

if (hasChromeRuntime) {
  ensurePollAlarm();
  scheduleNextPoll(0);

  chrome.storage.onChanged?.addListener?.((changes, areaName) => {
    const tokenChanged = areaName === 'session' && Object.prototype.hasOwnProperty.call(changes, 'bearerToken');
    const settingsChanged =
      areaName === 'local' &&
      (Object.prototype.hasOwnProperty.call(changes, 'daemonUrl') ||
        Object.prototype.hasOwnProperty.call(changes, 'liveControl'));
    if (tokenChanged || settingsChanged) {
      void clearExtensionError();
      resumePolling();
    }
  });

  chrome.alarms?.onAlarm?.addListener?.(alarm => {
    if (alarm?.name === POLL_ALARM_NAME && !pollPaused && !pollBusy) {
      scheduleNextPoll(0);
    }
  });

  chrome.runtime.onStartup?.addListener?.(() => {
    ensurePollAlarm();
    if (!pollPaused) scheduleNextPoll(0);
  });

  chrome.runtime.onInstalled.addListener(() => {
    ensurePollAlarm();
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({
        id: 'kova-open-sidepanel',
        title: 'Open KOVA WORK side panel',
        contexts: ['page', 'selection'],
      });
      chrome.contextMenus.create({
        id: 'kova-send-page',
        title: 'Send page to KOVA WORK',
        contexts: ['page'],
      });
      chrome.contextMenus.create({
        id: 'kova-send-selection',
        title: 'Send selection to KOVA WORK',
        contexts: ['selection'],
      });
    });
  });

  chrome.contextMenus.onClicked.addListener(async (info, tab) => {
    if (!tab?.id) return;
    try {
      if (info.menuItemId === 'kova-open-sidepanel') {
        await chrome.sidePanel?.open?.({ tabId: tab.id });
      } else if (info.menuItemId === 'kova-send-selection' && info.selectionText) {
        const prompt = `Context from browser selection:\n\n${frameUntrustedBrowserData(info.selectionText, {
          url: tab.url || 'browser tab',
        })}`;
        const res = await sendToKova(prompt);
        if (!res?.ok) {
          await setExtensionError(res?.error || 'Failed to send selection to KOVA WORK.');
        } else {
          await clearExtensionError();
        }
      } else if (info.menuItemId === 'kova-send-page') {
        const snap = await extractActiveTabSnapshot(tab.id);
        if (!snap) {
          await setExtensionError('Could not read active tab.');
          return;
        }
        const prompt = `Summarize and help with this page:\n\n${frameUntrustedBrowserData(snap.text, {
          title: snap.title,
          url: snap.url,
        })}`;
        const res = await sendToKova(prompt);
        if (!res?.ok) {
          await setExtensionError(res?.error || 'Failed to send page to KOVA WORK.');
        } else {
          await clearExtensionError();
        }
      }
    } catch (err) {
      await setExtensionError(String(err));
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    (async () => {
      try {
        ensurePollAlarm();
        if (pollTimer === null && !pollBusy && !pollPaused) {
          scheduleNextPoll(0);
        }
        if (msg?.type === 'health') {
          sendResponse(await checkDaemonHealth());
        } else if (msg?.type === 'snapshot') {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          if (!tab?.id) return sendResponse({ ok: false, error: 'No active tab' });
          const snap = await extractActiveTabSnapshot(tab.id);
          sendResponse({ ok: true, snapshot: snap });
        } else if (msg?.type === 'list_tabs') {
          const tabs = await chrome.tabs.query({});
          sendResponse({
            ok: true,
            tabs: tabs.map(t => ({
              id: t.id,
              title: t.title,
              url: redactSensitiveUrl(t.url),
              active: t.active,
            })),
          });
        } else if (msg?.type === 'dom_action') {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          if (!tab?.id) return sendResponse({ ok: false, error: 'No active tab' });
          sendResponse(resolveDomActionOutcome(await runDomAction(tab.id, msg.action)));
        } else if (msg?.type === 'send_to_kova') {
          sendResponse(await sendToKova(msg.prompt || ''));
        } else if (msg?.type === 'poll_run') {
          const cfg = await getConfig();
          if (!cfg.token) return sendResponse({ ok: false, error: 'Save your daemon bearer token first.' });
          const res = await fetch(`${cfg.baseUrl}/v1/runs/${encodeURIComponent(msg.runId)}`, {
            headers: { Authorization: `Bearer ${cfg.token}` },
            signal: AbortSignal.timeout(FETCH_TIMEOUT_SHORT_MS),
          });
          if (!res.ok) return sendResponse({ ok: false, error: `HTTP ${res.status}` });
          sendResponse({ ok: true, snap: await res.json() });
        } else {
          sendResponse({ ok: false, error: 'Unknown message type' });
        }
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
    })();
    return true;
  });
}
