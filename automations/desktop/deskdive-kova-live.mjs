// Live DeskDive MCP recipe test against the running KOVA AGENT window.
// Requires: KOVA debug app + Vite dev page on 127.0.0.1:5173 with WebView2 CDP
// on 9222, and DeskDive installed (deskdive.exe mcp --headless).
// DeskDive performs the real desktop input (clicks / overlay); CDP is only used
// to read the UI geometry and confirm which screen became active.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const DESKDIVE = process.env.DESKDIVE_EXE || path.join(process.env.LOCALAPPDATA || "", "DeskDive", "bin", "deskdive.exe");
const CDP_PORT = Number(process.env.CDP_PORT || 9222);
const OUT_PATH = process.argv[2];
const NAV_LABELS = ["Overview", "Workspaces", "Relay chat", "Webhook server", "Governor", "Evals", "AI Team", "Tasks", "Meetings", "People", "Live dashboard", "Diagnostics", "Workspace settings", "Checkpoints", "Vault"];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { startedAt: new Date().toISOString(), deskdive: DESKDIVE, visited: [], screens: [], result: "FAIL" };

// ---------- CDP (read geometry / verify active screen; never clicks) ----------
const pages = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
const page = pages.find((x) => x.type === "page" && x.webSocketDebuggerUrl);
if (!page) throw new Error("KOVA WebView2 CDP page not found");
const cdp = new WebSocket(page.webSocketDebuggerUrl);
let cdpId = 1;
const cdpPending = new Map();
cdp.addEventListener("message", (ev) => { const m = JSON.parse(ev.data); if (m.id && cdpPending.has(m.id)) { cdpPending.get(m.id)(m.result); cdpPending.delete(m.id); } });
await new Promise((resolve, reject) => { cdp.addEventListener("open", resolve); cdp.addEventListener("error", () => reject(new Error("CDP connect failed"))); });
function cdpSend(method, params = {}) { return new Promise((resolve) => { const id = cdpId++; cdpPending.set(id, resolve); cdp.send(JSON.stringify({ id, method, params })); }); }
async function cdpEval(expression) {
  const r = await cdpSend("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error("CDP eval: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result?.value;
}
async function getGeometry() {
  return cdpEval(`(() => {
    const navs = Array.from(document.querySelectorAll('button')).map(b => {
      const r = b.getBoundingClientRect();
      return { text: (b.innerText || '').replace(/\\s+/g, ' ').trim(), x: r.x, y: r.y, w: r.width, h: r.height };
    }).filter(x => x.y < 90 && x.w > 0 && x.h > 0 && !/Search pages/i.test(x.text));
    return { screenX, screenY, screenW: screen.width, screenH: screen.height, innerWidth, innerHeight, navs };
  })()`);
}
async function activeScreen() {
  return cdpEval(`(() => {
    const active = Array.from(document.querySelectorAll('button[aria-current="page"]')).map(b => (b.innerText || '').replace(/\\s+/g, ' ').trim());
    const main = (document.querySelector('main')?.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 140);
    const body = (document.body.innerText || '');
    return { active: active[0] || null, mainHead: main, hasErrorText: /Something went wrong|Unhandled|TypeError|ReferenceError|Cannot read/i.test(body) };
  })()`);
}
function navPoint(geo, label) {
  const item = geo.navs.find((n) => n.text.includes(label));
  if (!item) throw new Error(`nav button not found: ${label}`);
  return {
    x: Number(((geo.screenX + item.x + item.w / 2) / geo.screenW).toFixed(6)),
    y: Number(((geo.screenY + item.y + item.h / 2) / geo.screenH).toFixed(6)),
  };
}

// ---------- DeskDive MCP stdio client ----------
const dd = spawn(DESKDIVE, ["mcp", "--headless"], { stdio: ["pipe", "pipe", "pipe"] });
let ddBuf = "";
let ddSeq = 0;
const ddPending = new Map();
dd.stdout.setEncoding("utf8");
dd.stdout.on("data", (chunk) => {
  ddBuf += chunk;
  let idx;
  while ((idx = ddBuf.indexOf("\n")) >= 0) {
    const line = ddBuf.slice(0, idx).trim(); ddBuf = ddBuf.slice(idx + 1);
    if (!line.startsWith("{")) continue;
    let msg; try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id && ddPending.has(msg.id)) { ddPending.get(msg.id)(msg); ddPending.delete(msg.id); }
  }
});
let ddErr = "";
dd.stderr.setEncoding("utf8");
dd.stderr.on("data", (c) => { ddErr += c; });
function ddRaw(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++ddSeq;
    ddPending.set(id, resolve);
    const msg = { jsonrpc: "2.0", id, method };
    if (params !== undefined) msg.params = params;
    dd.stdin.write(JSON.stringify(msg) + "\n");
    setTimeout(() => { if (ddPending.has(id)) { ddPending.delete(id); reject(new Error("DeskDive MCP timeout: " + method)); } }, 20000);
  });
}
function parseToolResponse(resp) {
  const result = resp.result || {};
  const texts = (result.content || []).filter((c) => c.type === "text").map((c) => c.text);
  let parsed = null;
  if (texts.length) { try { parsed = JSON.parse(texts[0]); } catch { parsed = texts[0]; } }
  return { isError: result.isError, parsed, raw_error: resp.error };
}
async function ddCall(name, args = {}) {
  return parseToolResponse(await ddRaw("tools/call", { name, arguments: args }));
}
async function ddStatus() { return (await ddCall("session_status")).parsed; }
async function ddObserve() {
  const r = await ddCall("desktop_observe", { max_size: [640, 360] });
  if (r.isError || r.raw_error || !r.parsed) throw new Error("desktop_observe failed: " + JSON.stringify({ isError: r.isError, raw_error: r.raw_error, parsed: typeof r.parsed === "string" ? r.parsed.slice(0, 300) : r.parsed }));
  return r.parsed;
}
async function ddAct(obs, action, commandId) {
  const st = await ddStatus();
  const envelope = {
    session_id: st.session_id, generation_id: st.generation_id, seq: st.next_seq,
    command_id: commandId, observation_id: obs.observation_id, scene_revision: st.scene_revision,
  };
  return ddCall("desktop_act", { envelope, action });
}
async function ddAnnotate(obs, shapes, commandId) {
  const st = await ddStatus();
  const envelope = {
    session_id: st.session_id, generation_id: st.generation_id, seq: st.next_seq,
    command_id: commandId, observation_id: obs.observation_id, scene_revision: st.scene_revision,
  };
  return ddCall("overlay_annotate", { envelope, base_revision: st.scene_revision, shapes });
}

try {
  await ddRaw("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "kova-live-recipe", version: "1.0" } });
  const tools = (await ddRaw("tools/list")).result.tools.map((t) => t.name);
  report.tools = tools;

  const geo0 = await getGeometry();
  report.webviewGeometry = { screenX: geo0.screenX, screenY: geo0.screenY, screenW: geo0.screenW, screenH: geo0.screenH, innerWidth: geo0.innerWidth, innerHeight: geo0.innerHeight, navCount: geo0.navs.length };

  let obs = await ddObserve();
  const win = obs.active_window || {};
  report.initialWindow = { app: win.app, title: win.title, editable: win.editable, bounds: obs.bounds };
  report.observations = 1;
  const title = win.title || "";
  if (!/^KOVA AGENT$/i.test(title)) {
    report.aborted = `KOVA window not focused (active title=${JSON.stringify(title)}); no input sent`;
    fs.writeFileSync(OUT_PATH, JSON.stringify(report, null, 2) + "\n");
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = 3;
  } else {
    // Recipe 1: walk each top-nav screen with real DeskDive clicks, re-observing after each.
    let prevActive = (await activeScreen()).active;
    report.initialActive = prevActive;
    for (let i = 0; i < NAV_LABELS.length; i++) {
      const label = NAV_LABELS[i];
      const geo = await getGeometry();
      // Re-observe before each action so the envelope matches current screen.
      obs = await ddObserve(); report.observations++;
      const point = navPoint(geo, label);
      const clicked = await ddAct(obs, { click: { target: { point }, button: "left", count: 1 } }, `kova-nav-${i + 1}`);
      await sleep(850);
      const screen = await activeScreen();
      obs = await ddObserve(); report.observations++;
      const entry = {
        label, point,
        click: { isError: clicked.isError, status: clicked.parsed?.status, reason: clicked.parsed?.reason },
        active: screen.active,
        mainHead: screen.mainHead,
        hasErrorText: screen.hasErrorText,
        matched: Boolean(screen.active && screen.active.includes(label)),
      };
      report.screens.push(entry);
      if (clicked.isError || !["executed", "verified"].includes(clicked.parsed?.status)) {
        report.failure = `click failed on ${label}: ${JSON.stringify(clicked.parsed)}`;
        break;
      }
      if (!entry.matched) {
        // Do not blindly continue if a click landed on the wrong control.
        report.failure = `active screen mismatch after clicking ${label}: got ${JSON.stringify(screen.active)}`;
        break;
      }
      prevActive = screen.active;
    }

    // Annotate the Evals screen (recipe 1 evidence marker) if we reached it.
    const evalsEntry = report.screens.find((s) => s.label === "Evals");
    if (evalsEntry && evalsEntry.matched && !report.failure) {
      obs = await ddObserve(); report.observations++;
      const box = { x: Math.round(obs.bounds.width * 0.20), y: Math.round(obs.bounds.height * 0.20), width: Math.round(obs.bounds.width * 0.55), height: Math.round(obs.bounds.height * 0.30) };
      const ann = await ddAnnotate(obs, [
        { box: { bounds: box } },
        { label: { at: { x: 0.22, y: 0.17 }, text: "KOVA recipe-1 smoke evidence" } },
      ], "kova-recipe-annotate");
      report.annotate = { isError: ann.isError, status: ann.parsed?.status, reason: ann.parsed?.reason };
      await sleep(350);
    }
    const stBefore = await ddStatus();
    report.statusBeforeStop = { state: stBefore.state, generation_id: stBefore.generation_id, scene_revision: stBefore.scene_revision };
    const stop = await ddCall("session_stop");
    report.stop = { status: stop.parsed?.state || null };
    const stAfter = await ddStatus();
    report.statusAfterStop = { state: stAfter.state };
    const visitedCount = report.screens.filter((s) => s.matched).length;
    const allMatched = visitedCount === NAV_LABELS.length;
    const noErrors = report.screens.every((s) => !s.hasErrorText);
    report.result = allMatched && noErrors && ["executed", "verified"].includes(report.annotate?.status) && report.statusAfterStop.state === "terminated" ? "PASS" : "FAIL";
    report.visitedCount = visitedCount;
    report.totalNavScreens = NAV_LABELS.length;
  }
} catch (err) {
  report.error = String(err?.stack || err);
  try { await ddCall("session_stop"); } catch {}
} finally {
  try { dd.stdin.end(); } catch {}
  try { dd.kill(); } catch {}
  try { cdp.close(); } catch {}
  report.finishedAt = new Date().toISOString();
  if (OUT_PATH) fs.writeFileSync(OUT_PATH, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ result: report.result, initialWindow: report.initialWindow, visitedCount: report.visitedCount, total: report.totalNavScreens, failure: report.failure, annotate: report.annotate, stop: report.stop, statusAfterStop: report.statusAfterStop, error: report.error }, null, 2));
  if (report.result !== "PASS") process.exitCode = 1;
}
