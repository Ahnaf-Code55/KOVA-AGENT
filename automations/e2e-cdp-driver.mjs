// Drives the packaged/debug KOVA Tauri app over WebView2 CDP to execute the
// Issue #4 end-to-end smoke checklist against the live backend.
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Usage: start KOVA (debug build) with WebView2 remote debugging and the Vite
// dev server on 127.0.0.1:5173, then from the repo root run:
//   node automations/e2e-cdp-driver.mjs [report.json]
// Set CDP_PORT to override 9222; KOVA_REPO_ROOT defaults to the current folder.
const CDP_PORT = Number(process.env.CDP_PORT || 9222);
const REPO_ROOT = process.env.KOVA_REPO_ROOT || process.cwd();
const OUT_PATH = process.argv[2];
const MARKER = "KOVA smoke-e2e 2026-12-24";
const ROOM = "smoke-e2e-20261224";
const WORKSPACE = "qa";
const HOOK_ID = "smoke-e2e-20261224";
const SECRET_NAME = `webhook_${HOOK_ID}`;
const LEASE_TASK = "smoke-e2e-20261224";

const report = { startedAt: new Date().toISOString(), checks: {}, cleanup: {} };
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
        const list = await res.json();
        const pages = list.filter((x) => x.type === "page" && x.webSocketDebuggerUrl);
        if (pages.length) return pages[0];
      }
    } catch {}
    await sleep(400);
  }
  throw new Error("WebView2 CDP target not found on port " + CDP_PORT);
}

function connect(url) {
  return new Promise((resolve, reject) => {
    ws = new WebSocket(url);
    ws.addEventListener("open", () => resolve());
    ws.addEventListener("error", (e) => reject(new Error("CDP websocket error: " + (e.message || e))));
    ws.addEventListener("message", (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  });
}

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const res = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  if (res.exceptionDetails) {
    const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text || JSON.stringify(res.exceptionDetails);
    throw new Error("JS exception: " + desc);
  }
  return res.result?.value;
}

async function invoke(cmd, args = {}) {
  return evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`);
}

async function waitUntil(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return true;
    await sleep(150);
  }
  throw new Error(`timeout waiting for ${label}`);
}

function git(args, cwd) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  return { status: r.status, stdout: (r.stdout || "").trim(), stderr: (r.stderr || "").trim() };
}

async function main() {
  const target = await waitForTarget();
  report.cdpTarget = { title: target.title, url: target.url };
  await connect(target.webSocketDebuggerUrl);
  await send("Runtime.enable");
  await waitUntil(async () => (await evaluate("typeof window.__TAURI_INTERNALS__")) === "object", 15000, "__TAURI_INTERNALS__");

  // 0. App info
  const appInfo = await invoke("app_info");
  report.checks.appInfo = appInfo;

  // 1. SSE event stream
  const sseStart = await invoke("event_stream_start", { port: 48125 });
  const sseHealthRes = await fetch("http://127.0.0.1:48125/health");
  const sseHealth = await sseHealthRes.json();
  const disallowed = await fetch("http://127.0.0.1:48125/events", { headers: { Origin: "http://smoke.invalid" } });
  const disallowedStatus = disallowed.status;
  await disallowed.body?.cancel().catch(() => {});

  const controller = new AbortController();
  const streamRes = await fetch("http://127.0.0.1:48125/events", {
    headers: { Origin: "http://127.0.0.1:5173", Accept: "text/event-stream" },
    signal: controller.signal,
  });
  const sseContentType = streamRes.headers.get("content-type") || "";
  const allowOrigin = streamRes.headers.get("access-control-allow-origin") || "";
  const vary = streamRes.headers.get("vary") || "";
  const reader = streamRes.body.getReader();
  const decoder = new TextDecoder();
  let streamText = "";
  const reading = (async () => {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        streamText += decoder.decode(value, { stream: true });
      }
    } catch {}
  })();
  try { await invoke("harness_lease_release", { taskId: LEASE_TASK }); } catch {}
  const claimed = await invoke("harness_lease_claim", { taskId: LEASE_TASK, agentId: "smoke-e2e", patterns: [`${LEASE_TASK}/**`] });
  const released = await invoke("harness_lease_release", { taskId: LEASE_TASK });
  await waitUntil(() => streamText.includes("event: lease_claimed") && streamText.includes("event: lease_released"), 6000, "SSE lease frames");
  controller.abort();
  await reading.catch(() => {});
  const sseStatus = await invoke("event_stream_status");
  const recent = await invoke("event_stream_recent", { limit: 10 });
  report.checks.sse = {
    start: sseStart,
    health: sseHealth,
    healthStatus: sseHealthRes.status,
    eventsStatus: streamRes.status,
    contentType: sseContentType,
    allowOrigin,
    vary,
    disallowedOriginStatus: disallowedStatus,
    streamContainsLeaseClaimed: streamText.includes("event: lease_claimed"),
    streamContainsLeaseReleased: streamText.includes("event: lease_released"),
    sampleFrames: streamText.split("\n\n").filter(Boolean).slice(0, 4),
    statusAfter: sseStatus,
    recentKinds: recent.map((e) => e.kind),
    claimedCount: claimed.length,
    releasedCount: released.length,
  };

  // 2. Relay
  const relayStart = await invoke("relay_start", { port: 48120 });
  const relayHealthRes = await fetch("http://127.0.0.1:48120/health");
  const relayHealth = await relayHealthRes.json();
  const postRes = await fetch(`http://127.0.0.1:48120/rooms/${ROOM}/messages?workspace=${WORKSPACE}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sender: "smoke-e2e", body: MARKER }),
  });
  const postBody = await postRes.json();
  const qaRes = await fetch(`http://127.0.0.1:48120/rooms/${ROOM}/messages?workspace=${WORKSPACE}`);
  const qaBody = await qaRes.json();
  const personalRes = await fetch(`http://127.0.0.1:48120/rooms/${ROOM}/messages?workspace=personal`);
  const personalBody = await personalRes.json();
  const rooms = await invoke("relay_list_rooms", { workspaceId: WORKSPACE });
  const msgs = await invoke("relay_list_messages", { workspaceId: WORKSPACE, roomId: ROOM, limit: 20 });
  report.checks.relay = {
    start: relayStart,
    health: relayHealth,
    healthStatus: relayHealthRes.status,
    postStatus: postRes.status,
    postOk: postBody.ok,
    postMessage: { workspaceId: postBody.message?.workspaceId, roomId: postBody.message?.roomId, sender: postBody.message?.sender, bodyMatchesMarker: postBody.message?.body === MARKER },
    qaListStatus: qaRes.status,
    qaContainsMarker: (qaBody.messages || []).some((m) => m.body === MARKER),
    personalListStatus: personalRes.status,
    personalMeetsMarker: (personalBody.messages || []).some((m) => m.body === MARKER),
    ipcRoomsIncludeRoom: (rooms || []).includes(ROOM),
    ipcMessagesContainMarker: (msgs || []).some((m) => m.body === MARKER),
  };

  // 3. Webhooks
  const secret = crypto.randomBytes(16).toString("hex");
  try { await invoke("secrets_delete", { name: SECRET_NAME }); } catch {}
  const secretSet = await invoke("secrets_set", { name: SECRET_NAME, value: secret });
  const webhookStart = await invoke("webhook_server_start", { port: 47821 });
  const whHealthRes = await fetch("http://127.0.0.1:47821/health");
  const whHealth = await whHealthRes.json();
  const whWrong = await fetch(`http://127.0.0.1:47821/hooks/${HOOK_ID}`, {
    method: "POST", headers: { "Content-Type": "application/json", "x-md-webhook-secret": "wrong" }, body: JSON.stringify({ event: "smoke" }),
  });
  const whWrongStatus = whWrong.status;
  const whWrongBody = await whWrong.text();
  const whPayload = { event: "smoke.e2e", marker: MARKER };
  const whOk = await fetch(`http://127.0.0.1:47821/hooks/${HOOK_ID}`, {
    method: "POST", headers: { "Content-Type": "application/json", "x-md-webhook-secret": secret }, body: JSON.stringify(whPayload),
  });
  const whOkStatus = whOk.status;
  const whOkBody = await whOk.json();
  await sleep(200);
  const whEvents = await invoke("webhook_events_list");
  const firstWh = (whEvents || [])[0];
  report.checks.webhook = {
    secretSet: { name: secretSet.name, present: secretSet.present },
    start: webhookStart,
    health: whHealth,
    healthStatus: whHealthRes.status,
    wrongSecretStatus: whWrongStatus,
    wrongSecretBody: whWrongBody,
    acceptedStatus: whOkStatus,
    acceptedBody: whOkBody,
    eventListed: Boolean(firstWh),
    eventHookIdMatches: firstWh?.hookId === HOOK_ID,
    eventPayloadMarkerMatches: firstWh?.payload?.marker === MARKER,
    eventCount: (whEvents || []).length,
  };

  // 3b. Run the committed smoke-check.mjs against the live app
  let smokeCheckOut = "";
  let smokeCheckExit = -1;
  try {
    smokeCheckOut = execFileSync(process.execPath, [path.join(REPO_ROOT, "automations", "smoke-check.mjs")], { cwd: REPO_ROOT, encoding: "utf8", timeout: 60000 });
    smokeCheckExit = 0;
  } catch (e) {
    smokeCheckOut = (e.stdout || "") + (e.stderr || "");
    smokeCheckExit = e.status ?? -1;
  }
  report.checks.smokeCheck = { exitCode: smokeCheckExit, output: smokeCheckOut.trim().split(/\r?\n/) };

  // 4. Checkpoint save/restore via IPC on a scratch git repo
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kova-cp-e2e-"));
  try {
    assert(git(["init"], scratch).status === 0, "git init");
    git(["config", "user.email", "smoke@example.invalid"], scratch);
    git(["config", "user.name", "smoke"], scratch);
    git(["config", "core.autocrlf", "false"], scratch);
    fs.writeFileSync(path.join(scratch, "tracked.txt"), "one\n");
    fs.writeFileSync(path.join(scratch, "untracked.txt"), "untracked\n");
    git(["add", "tracked.txt"], scratch);
    assert(git(["commit", "-m", "init"], scratch).status === 0, "git commit");
    fs.writeFileSync(path.join(scratch, "tracked.txt"), "two\n");
    const cp = await invoke("checkpoint_save", { label: "smoke-e2e", repoCwd: scratch });
    fs.writeFileSync(path.join(scratch, "tracked.txt"), "three\n");
    fs.writeFileSync(path.join(scratch, "untracked.txt"), "keep me\n");
    const restored = await invoke("checkpoint_restore", { id: cp.id, repoCwd: scratch });
    const trackedAfter = fs.readFileSync(path.join(scratch, "tracked.txt"), "utf8");
    const untrackedAfter = fs.readFileSync(path.join(scratch, "untracked.txt"), "utf8");
    const log = git(["log", "--oneline"], scratch);
    const refs = git(["for-each-ref", "refs/kova-checkpoints"], scratch);
    const list = await invoke("checkpoint_list", { repoCwd: scratch });
    report.checks.checkpoint = {
      id: cp.id,
      label: cp.label,
      commit: cp.commit,
      restoredReturn: restored,
      trackedAfter: JSON.stringify(trackedAfter),
      trackedRestored: trackedAfter === "two\n",
      untrackedPreserved: untrackedAfter === "keep me\n",
      commitCount: log.stdout ? log.stdout.split(/\r?\n/).length : 0,
      historyUnpolluted: log.stdout.split(/\r?\n/).length === 1,
      refsContainCheckpoint: refs.stdout.includes(cp.id),
      checkpointListed: (list || []).some((x) => x.id === cp.id),
    };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }

  // 5. Evals via IPC (optional smoke)
  const bench = await invoke("evals_benchmark_context", { repoCwd: REPO_ROOT });
  const evalRun = await invoke("evals_run", { label: "smoke-e2e-20261224", repoCwd: REPO_ROOT });
  report.checks.evals = {
    benchmark: { filesScanned: bench.filesScanned, repoMapBytes: bench.repoMapBytes, firstCallMs: bench.firstCallMs, cachedCallMs: bench.cachedCallMs, secondCallWasCached: bench.secondCallWasCached, trimSavedPct: bench.trimSavedPct },
    run: { id: evalRun.id, label: evalRun.label, passed: evalRun.passed, total: evalRun.total, passRatePct: evalRun.passRatePct, durationMs: evalRun.durationMs, repoMapBytes: evalRun.repoMapBytes, trimSavedPct: evalRun.trimSavedPct, cases: evalRun.cases },
  };

  // Cleanup: delete test secret and stop test servers; release lease if any.
  try { await invoke("harness_lease_release", { taskId: LEASE_TASK }); } catch {}
  try { report.cleanup.secretDeleted = await invoke("secrets_delete", { name: SECRET_NAME }); } catch (e) { report.cleanup.secretDeletedError = String(e); }
  try { report.cleanup.webhookStopped = (await invoke("webhook_server_stop")).running === false; } catch (e) { report.cleanup.webhookStopError = String(e); }
  try { report.cleanup.relayStopped = (await invoke("relay_stop")).running === false; } catch (e) { report.cleanup.relayStopError = String(e); }
  try { report.cleanup.sseStopped = (await invoke("event_stream_stop")).running === false; } catch (e) { report.cleanup.sseStopError = String(e); }

  const c = report.checks;
  const overall =
    c.appInfo?.runtime === "rust-tauri-v2" &&
    c.sse.healthStatus === 200 && c.sse.health.ok === true && c.sse.health.running === true &&
    c.sse.eventsStatus === 200 && c.sse.contentType.startsWith("text/event-stream") &&
    c.sse.disallowedOriginStatus === 403 && c.sse.streamContainsLeaseClaimed && c.sse.streamContainsLeaseReleased &&
    c.relay.healthStatus === 200 && c.relay.health.service === "kova-agent-relay-rust" &&
    c.relay.postStatus === 202 && c.relay.qaContainsMarker === true && c.relay.personalMeetsMarker === false &&
    c.relay.ipcRoomsIncludeRoom && c.relay.ipcMessagesContainMarker &&
    c.webhook.healthStatus === 200 && c.webhook.health.backend === "rust" &&
    c.webhook.wrongSecretStatus === 401 && c.webhook.acceptedStatus === 202 && c.webhook.acceptedBody?.ok === true &&
    c.webhook.eventListed && c.webhook.eventHookIdMatches && c.webhook.eventPayloadMarkerMatches &&
    c.smokeCheck.exitCode === 0 &&
    c.checkpoint.trackedRestored && c.checkpoint.untrackedPreserved && c.checkpoint.historyUnpolluted &&
    c.checkpoint.refsContainCheckpoint && c.checkpoint.checkpointListed &&
    c.evals.run.passed === 3 && c.evals.run.total === 3;
  report.result = overall ? "PASS" : "FAIL";
  report.finishedAt = new Date().toISOString();
  if (OUT_PATH) fs.writeFileSync(OUT_PATH, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log(JSON.stringify({ result: report.result, checks: Object.keys(report.checks), cleanup: report.cleanup, smokeCheck: c.smokeCheck }, null, 2));
  if (!overall) process.exitCode = 1;
}

main().catch((err) => {
  report.result = "ERROR";
  report.error = String(err?.stack || err);
  report.finishedAt = new Date().toISOString();
  if (OUT_PATH) fs.writeFileSync(OUT_PATH, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.error("E2E driver error:", err);
  process.exit(1);
}).finally(() => {
  try { ws?.close(); } catch {}
});
