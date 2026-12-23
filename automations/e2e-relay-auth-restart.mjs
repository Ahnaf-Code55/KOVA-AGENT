// Live verification for Issue #68: relay auth with vault `relay_token` and
// SQLite persistence across an app restart.
//
// Two phases so the caller can restart kova-agent between them:
//   KOVA_RELAY_TOKEN=<secret> node automations/e2e-relay-auth-restart.mjs setup  --state state.json --report report.json
//   (kill + relaunch kova-agent with WebView2 remote debugging and Vite dev server)
//   KOVA_RELAY_TOKEN=<secret> node automations/e2e-relay-auth-restart.mjs verify --state state.json --report report.json
//
// The token is only read from the environment; it is never written to the
// report or committed. The relay test room is cleaned from relay.db separately.
import fs from "node:fs";

const CDP_PORT = Number(process.env.CDP_PORT || 9222);
const TOKEN = process.env.KOVA_RELAY_TOKEN;
const [phase, ...rest] = process.argv.slice(2);
const args = {};
for (let i = 0; i < rest.length; i += 2) args[rest[i].replace(/^--/, "")] = rest[i + 1];
const STATE_PATH = args.state;
const REPORT_PATH = args.report;
const WORKSPACE = "smoke-auth-20261224";
const ROOM = "relay-persist-20261224";
const MARKER = "KOVA relay auth+restart persistence 2026-12-24";

if (!TOKEN) { console.error("KOVA_RELAY_TOKEN is required"); process.exit(2); }
if (!["setup", "verify"].includes(phase) || !STATE_PATH || !REPORT_PATH) {
  console.error("usage: setup|verify --state <file> --report <file>");
  process.exit(2);
}

let ws;
let nextId = 1;
const pending = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function assert(cond, msg) { if (!cond) throw new Error(`ASSERT: ${msg}`); }

async function waitForTarget() {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
      if (res.ok) {
        const pages = (await res.json()).filter((x) => x.type === "page" && x.webSocketDebuggerUrl);
        if (pages.length) return pages[0];
      }
    } catch {}
    await sleep(400);
  }
  throw new Error("WebView2 CDP target not found");
}

function connect(url) {
  return new Promise((resolve, reject) => {
    ws = new WebSocket(url);
    ws.addEventListener("open", () => resolve());
    ws.addEventListener("error", (e) => reject(new Error("CDP websocket error")));
    ws.addEventListener("message", (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id); pending.delete(msg.id);
        if (msg.error) p.reject(new Error(JSON.stringify(msg.error))); else p.resolve(msg.result);
      }
    });
  });
}
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = nextId++; pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const res = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  if (res.exceptionDetails) throw new Error("JS exception: " + (res.exceptionDetails.exception?.description || res.exceptionDetails.text));
  return res.result?.value;
}
async function invoke(cmd, args = {}) {
  return evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`);
}
async function waitUntil(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { if (await fn()) return; await sleep(150); }
  throw new Error("timeout waiting for " + label);
}
const authHeaders = () => ({ Authorization: `Bearer ${TOKEN}` });

async function connectApp() {
  const target = await waitForTarget();
  await connect(target.webSocketDebuggerUrl);
  await send("Runtime.enable");
  await waitUntil(async () => (await evaluate("typeof window.__TAURI_INTERNALS__")) === "object", 15000, "__TAURI_INTERNALS__");
  return target;
}

async function setup() {
  const target = await connectApp();
  const report = { issue: 68, phase: "setup", startedAt: new Date().toISOString(), cdpTarget: { url: target.url } };
  const secretsBefore = await invoke("secrets_list");
  const existing = (secretsBefore || []).find((s) => s.name === "relay_token");
  assert(!existing, "relay_token already exists in the vault; refusing to overwrite an existing secret");
  report.secretsBefore = { count: (secretsBefore || []).length, relayTokenPresent: false };

  const secretSet = await invoke("secrets_set", { name: "relay_token", value: TOKEN });
  report.secretSet = { name: secretSet.name, present: secretSet.present };
  const relayStart = await invoke("relay_start", { port: 48120 });
  report.relayStart = { running: relayStart.running, host: relayStart.host, port: relayStart.port, url: relayStart.url, authEnabled: relayStart.authEnabled };

  const healthRes = await fetch("http://127.0.0.1:48120/health");
  const healthBody = await healthRes.json();
  const unauthGet = await fetch(`http://127.0.0.1:48120/rooms/${ROOM}/messages?workspace=${WORKSPACE}`);
  const unauthGetStatus = unauthGet.status;
  const unauthGetBody = await unauthGet.text();
  const authGetEmpty = await fetch(`http://127.0.0.1:48120/rooms/${ROOM}/messages?workspace=${WORKSPACE}`, { headers: authHeaders() });
  const unauthPost = await fetch(`http://127.0.0.1:48120/rooms/${ROOM}/messages?workspace=${WORKSPACE}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sender: "smoke", body: MARKER }),
  });
  const unauthPostStatus = unauthPost.status;
  const authPost = await fetch(`http://127.0.0.1:48120/rooms/${ROOM}/messages?workspace=${WORKSPACE}`, {
    method: "POST", headers: { "Content-Type": "application/json", ...authHeaders() }, body: JSON.stringify({ sender: "smoke", body: MARKER }),
  });
  const authPostStatus = authPost.status;
  const authPostBody = await authPost.json();
  const authGet = await fetch(`http://127.0.0.1:48120/rooms/${ROOM}/messages?workspace=${WORKSPACE}`, { headers: authHeaders() });
  const authGetStatus = authGet.status;
  const authGetBody = await authGet.json();
  const ipcMessages = await invoke("relay_list_messages", { workspaceId: WORKSPACE, roomId: ROOM, limit: 20 });
  const ipcRooms = await invoke("relay_list_rooms", { workspaceId: WORKSPACE });
  report.relayAuth = {
    healthStatus: healthRes.status,
    health: healthBody,
    unauthGetStatus,
    unauthGetBody: unauthGetBody.slice(0, 120),
    authGetStatus,
    unauthPostStatus,
    authPostStatus,
    authPostOk: authPostBody.ok,
    authPostMessage: { workspaceId: authPostBody.message?.workspaceId, roomId: authPostBody.message?.roomId, bodyMatchesMarker: authPostBody.message?.body === MARKER },
    authGetBodyContainsMarker: (authGetBody.messages || []).some((m) => m.body === MARKER),
    ipcMessagesContainMarker: (ipcMessages || []).some((m) => m.body === MARKER),
    ipcRoomsIncludeRoom: (ipcRooms || []).includes(ROOM),
    statusKeys: Object.keys(relayStart).sort(),
  };
  fs.writeFileSync(STATE_PATH, JSON.stringify({ workspace: WORKSPACE, room: ROOM, marker: MARKER }, null, 2) + "\n");
  report.result = "PASS";
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log(JSON.stringify({ phase: "setup", result: report.result, relayAuth: report.relayAuth }, null, 2));
  assert(relayStart.authEnabled === true, "relay should have authEnabled true with relay_token set");
  assert(healthRes.status === 200 && healthBody.service === "kova-agent-relay-rust", "health");
  assert(unauthGetStatus === 401, "unauthenticated GET should be 401");
  assert(authGetStatus === 200, "authenticated GET should be 200");
  assert(unauthPostStatus === 401, "unauthenticated POST should be 401");
  assert(authPostStatus === 202 && authPostBody.ok === true, "authenticated POST should be 202");
  assert(report.relayAuth.authGetBodyContainsMarker, "marker missing from authenticated GET");
  assert(report.relayAuth.ipcMessagesContainMarker, "marker missing from IPC relay_list_messages");
}

async function verify() {
  const state = JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
  assert(state.workspace === WORKSPACE && state.room === ROOM, "state mismatch");
  const target = await connectApp();
  const report = { issue: 68, phase: "verify", startedAt: new Date().toISOString(), cdpTarget: { url: target.url } };
  const secrets = await invoke("secrets_list");
  const tokenStillPresent = (secrets || []).some((s) => s.name === "relay_token" && s.present);
  const relayStart = await invoke("relay_start", { port: 48120 });
  const healthRes = await fetch("http://127.0.0.1:48120/health");
  const healthBody = await healthRes.json();
  const unauthGet = await fetch(`http://127.0.0.1:48120/rooms/${ROOM}/messages?workspace=${WORKSPACE}`);
  const unauthGetStatus = unauthGet.status;
  const authGet = await fetch(`http://127.0.0.1:48120/rooms/${ROOM}/messages?workspace=${WORKSPACE}`, { headers: authHeaders() });
  const authGetStatus = authGet.status;
  const authGetBody = await authGet.json();
  const persistedMessages = (authGetBody.messages || []).filter((m) => m.body === MARKER);
  const ipcMessages = await invoke("relay_list_messages", { workspaceId: WORKSPACE, roomId: ROOM, limit: 20 });
  const localAppData = process.env.LOCALAPPDATA || "";
  const dbPath = localAppData ? `${localAppData}\\kova-agent\\relay.db` : null;
  const dbExists = dbPath ? fs.existsSync(dbPath) : false;
  report.restartPersistence = {
    tokenStillInVault: tokenStillPresent,
    relayStart: { running: relayStart.running, port: relayStart.port, authEnabled: relayStart.authEnabled },
    healthStatus: healthRes.status,
    health: healthBody,
    unauthGetStatus,
    authGetStatus,
    persistedMessageCount: persistedMessages.length,
    persistedMessage: persistedMessages[0] ? { workspaceId: persistedMessages[0].workspaceId, roomId: persistedMessages[0].roomId, sender: persistedMessages[0].sender, bodyMatchesMarker: persistedMessages[0].body === MARKER } : null,
    ipcMessagesContainMarker: (ipcMessages || []).some((m) => m.body === MARKER),
    relayDbExists: dbExists,
    relayDbSizeBytes: dbExists ? fs.statSync(dbPath).size : null,
  };
  const relayStop = await invoke("relay_stop");
  const deleted = await invoke("secrets_delete", { name: "relay_token" });
  const secretsAfter = await invoke("secrets_list");
  report.cleanup = {
    relayStopped: relayStop.running === false,
    relayTokenDeleted: deleted === true,
    relayTokenAbsentAfter: !(secretsAfter || []).some((s) => s.name === "relay_token"),
  };
  const ok = tokenStillPresent && relayStart.running && relayStart.authEnabled === true &&
    healthRes.status === 200 && unauthGetStatus === 401 && authGetStatus === 200 &&
    persistedMessages.length === 1 && report.restartPersistence.ipcMessagesContainMarker === true &&
    report.cleanup.relayStopped && report.cleanup.relayTokenDeleted && report.cleanup.relayTokenAbsentAfter;
  report.result = ok ? "PASS" : "FAIL";
  report.finishedAt = new Date().toISOString();
  let previous = null;
  try { previous = JSON.parse(fs.readFileSync(REPORT_PATH, "utf8")); } catch {}
  const setupReport = previous && previous.phase === "setup" ? previous : (previous?.setup || null);
  const combined = {
    issue: 68,
    setup: setupReport,
    verify: report,
    result: ok && (!setupReport || setupReport.result === "PASS") ? "PASS" : "FAIL",
    finishedAt: report.finishedAt,
  };
  fs.writeFileSync(REPORT_PATH, JSON.stringify(combined, null, 2) + "\n", "utf8");
  console.log(JSON.stringify({ phase: "verify", result: combined.result, restartPersistence: report.restartPersistence, cleanup: report.cleanup }, null, 2));
  if (!ok) process.exitCode = 1;
}

async function main() {
  try {
    if (phase === "setup") await setup(); else await verify();
  } finally {
    try { ws?.close(); } catch {}
  }
}
main().catch((err) => { console.error("error:", err?.stack || err); process.exit(1); });
