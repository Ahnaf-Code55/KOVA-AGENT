// Live relay auth fuzz + bind test for Issue #145.
//
// Drives the running KOVA Tauri app (WebView2 CDP) to:
//   1. attempt non-loopback relay binds WITHOUT relay_token (must fail closed);
//   2. set a random relay_token, start loopback relay, and fuzz Authorization
//      headers with raw sockets (empty, no scheme, wrong scheme, tab instead
//      of space, unicode/emoji, prefix/suffix matches, duplicate headers,
//      64 KB header, invalid UTF-8) verifying zero bypasses and no hangs;
//   3. repeat the correct/wrong-token timing probes;
//   4. with the token set, verify a non-loopback bind DOES start and still
//      requires Bearer auth (then stop + delete the token).
//
// Requires: debug kova-agent + Vite dev server on 127.0.0.1:5173 with WebView2
// remote debugging on 9222 (same setup as automations/e2e-cdp-driver.mjs).
// Usage (from repo root):
//   node automations/relay-auth-fuzz-test.mjs [report.json]
// The token value is generated here, kept only in memory / env below, never
// written to the report, and deleted from the vault during cleanup.
import net from "node:net";
import crypto from "node:crypto";
import fs from "node:fs";

const CDP_PORT = Number(process.env.CDP_PORT || 9222);
const OUT_PATH = process.argv[2];
const WORKSPACE = "smoke-authfuzz-20261224";
const ROOM = "auth-fuzz-20261224";
const TOKEN = crypto.randomBytes(24).toString("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const report = { issue: 145, startedAt: new Date().toISOString(), cases: [], bindChecks: [], result: "FAIL" };

function rawRequest(requestText, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = net.createConnection({ host: "127.0.0.1", port: 48120 });
    let data = "";
    let done = false;
    const finish = (status, body, extra = {}) => {
      if (done) return; done = true; clearTimeout(timer);
      try { socket.destroy(); } catch {}
      resolve({ status, body: (body || "").slice(0, 400), elapsedMs: Date.now() - started, ...extra });
    };
    const timer = setTimeout(() => finish(null, "", { timeout: true }), timeoutMs);
    socket.setEncoding("utf8");
    socket.on("connect", () => { socket.write(requestText); });
    socket.on("data", (chunk) => {
      data += chunk;
      const m = data.match(/^HTTP\/1\.[01] (\d{3})/);
      if (m && data.includes("\r\n\r\n")) {
        const status = Number(m[1]);
        const body = data.slice(data.indexOf("\r\n\r\n") + 4);
        const lenMatch = data.match(/Content-Length: (\d+)/i);
        const expected = lenMatch ? Number(lenMatch[1]) : 0;
        if (body.length >= expected) finish(status, body);
      }
    });
    socket.on("end", () => { const m = data.match(/^HTTP\/1\.[01] (\d{3})/); finish(m ? Number(m[1]) : null, data.slice(data.indexOf("\r\n\r\n") + 4)); });
    socket.on("error", (e) => finish(null, "", { socketError: String(e?.code || e) }));
  });
}

function getRequest(authHeaderLines, pathSuffix = "") {
  const lines = [
    `GET /rooms/${ROOM}/messages?workspace=${WORKSPACE}${pathSuffix} HTTP/1.1`,
    "Host: 127.0.0.1:48120",
    ...authHeaderLines,
    "",
    "",
  ];
  return lines.join("\r\n");
}

async function main() {
  const pages = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
  const page = pages.find((x) => x.type === "page" && x.webSocketDebuggerUrl);
  if (!page) throw new Error("KOVA WebView2 CDP page not found");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let nextId = 1;
  const pending = new Map();
  ws.addEventListener("message", (ev) => {
    let msg; try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id); pending.delete(msg.id);
      if (msg.error) p.reject(new Error(JSON.stringify(msg.error))); else p.resolve(msg.result);
    }
  });
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve);
    ws.addEventListener("error", () => reject(new Error("CDP connect")));
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const id = nextId++; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
  await send("Runtime.enable");
  async function evaluate(expression) {
    const res = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (res.exceptionDetails) throw new Error("JS exception: " + (res.exceptionDetails.exception?.description || res.exceptionDetails.text));
    return res.result?.value;
  }
  const invokeTry = async (cmd, args = {}) => {
    try {
      const wrapped = await evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)}).then((v) => ({ __ok: true, v })).catch((e) => ({ __ok: false, e: String(e) }))`);
      if (wrapped && wrapped.__ok === false) return { ok: false, error: String(wrapped.e).slice(0, 400) };
      return { ok: true, value: wrapped?.v };
    } catch (e) { return { ok: false, error: String(e).slice(0, 400) }; }
  };
  const invoke = async (cmd, args = {}) => { const r = await invokeTry(cmd, args); if (!r.ok) throw new Error(`${cmd} failed: ${r.error}`); return r.value; };
  // Wait until the Tauri bridge is injected (page may still be navigating from about:blank).
  {
    const deadline = Date.now() + 20000;
    let ready = false;
    while (Date.now() < deadline) {
      try { ready = (await evaluate("typeof window.__TAURI_INTERNALS__")) === "object"; } catch { ready = false; }
      if (ready) break;
      await sleep(250);
    }
    if (!ready) throw new Error("__TAURI_INTERNALS__ not ready on CDP page");
  }

  const cleanup = async () => {
    try { await invokeTry("relay_stop"); } catch {}
    try { await invokeTry("secrets_delete", { name: "relay_token" }); } catch {}
  };

  try {
    const secrets = await invoke("secrets_list");
    const existingToken = (secrets || []).some((s) => s.name === "relay_token");
    report.existingRelayToken = existingToken;
    if (existingToken) throw new Error("relay_token already exists in vault; refusing to overwrite it for this fuzz run");

    // 1) Non-loopback binds WITHOUT token must fail closed.
    for (const bindHost of ["0.0.0.0", "192.168.1.50"]) {
      const attempt = await invokeTry("relay_start", { port: 48120, bindHost });
      const status = await invoke("relay_status");
      report.bindChecks.push({ bindHost, scenario: "without token", started: attempt.ok && attempt.value?.running === true, errorExcerpt: attempt.ok ? null : attempt.error, statusRunning: status.running, authEnabled: status.authEnabled });
    }

    // 2) Set token + loopback start.
    await invoke("secrets_set", { name: "relay_token", value: TOKEN });
    const started = await invoke("relay_start", { port: 48120 });
    report.loopbackStart = { running: started.running, host: started.host, port: started.port, authEnabled: started.authEnabled };
    if (!started.running || started.authEnabled !== true) throw new Error("loopback relay with token did not start with auth enabled");

    const cases = [
      { name: "no_header", lines: [], expect: 401 },
      { name: "empty_header", lines: ["Authorization:"], expect: 401 },
      { name: "empty_token", lines: ["Authorization: Bearer"], expect: 401 },
      { name: "blank_token", lines: ["Authorization: Bearer "], expect: 401 },
      { name: "bare_token_no_scheme", lines: [`Authorization: ${TOKEN}`], expect: 401 },
      { name: "wrong_scheme_basic", lines: [`Authorization: Basic ${TOKEN}`], expect: 401 },
      { name: "wrong_scheme_token", lines: [`Authorization: Token ${TOKEN}`], expect: 401 },
      { name: "uppercase_scheme", lines: [`Authorization: BEARER ${TOKEN}`], expect: 401 },
      { name: "tab_separator", lines: [`Authorization: Bearer\t${TOKEN}`], expect: 401 },
      { name: "correct_lowercase_bearer", lines: [`Authorization: bearer ${TOKEN}`], expect: 200 },
      { name: "correct_exact", lines: [`Authorization: Bearer ${TOKEN}`], expect: 200 },
      { name: "wrong_token", lines: ["Authorization: Bearer wrong-token"], expect: 401 },
      { name: "prefix_match", lines: [`Authorization: Bearer ${TOKEN.slice(0, TOKEN.length - 1)}`], expect: 401 },
      { name: "suffix_extra", lines: [`Authorization: Bearer ${TOKEN}x`], expect: 401 },
      { name: "token_as_prefix_of_longer", lines: [`Authorization: Bearer ${TOKEN}extra`], expect: 401 },
      { name: "unicode_token", lines: ["Authorization: Bearer \u00e9\u00e9\u00e9"], expect: 401 },
      { name: "emoji_token", lines: ["Authorization: Bearer \ud83d\udd11\ud83d\udd11"], expect: 401 },
      { name: "homoglyph_scheme", lines: [`Authorization: B\u0435arer ${TOKEN}`], expect: 401 },
      { name: "duplicate_wrong_then_correct", lines: ["Authorization: Bearer wrong", `Authorization: Bearer ${TOKEN}`], expect: 400 },
      { name: "duplicate_correct_then_wrong", lines: [`Authorization: Bearer ${TOKEN}`, "Authorization: Bearer wrong"], expect: 400 },
      { name: "header_64kb", lines: [`Authorization: Bearer ${"A".repeat(64 * 1024)}`], expect: 400 },
    ];
    for (const c of cases) {
      const res = await rawRequest(getRequest(c.lines));
      const pass = c.expect === 400 ? (res.status === 400 || res.status === null) && !res.timeout : res.status === c.expect;
      report.cases.push({ name: c.name, expected: c.expect, status: res.status, elapsedMs: res.elapsedMs, timeout: !!res.timeout, socketError: res.socketError || null, pass, bodyExcerpt: res.body?.slice(0, 120) });
    }

    // Invalid UTF-8 in the head (raw bytes cannot go through the string helper above).
    {
      const startedAt = Date.now();
      const res = await new Promise((resolve) => {
        const socket = net.createConnection({ host: "127.0.0.1", port: 48120 });
        let data = ""; let done = false;
        const finish = (status) => { if (done) return; done = true; try { socket.destroy(); } catch {} resolve({ status, elapsedMs: Date.now() - startedAt }); };
        const timer = setTimeout(() => finish(null), 8000);
        socket.on("connect", () => {
          socket.write(Buffer.from(`GET /rooms/${ROOM}/messages?workspace=${WORKSPACE} HTTP/1.1\r\nHost: 127.0.0.1:48120\r\nAuthorization: Bearer \xff\xfe\r\n\r\n`, "latin1"));
        });
        socket.setEncoding("utf8");
        socket.on("data", (chunk) => { data += chunk; const m = data.match(/^HTTP\/1\.[01] (\d{3})/); if (m) { clearTimeout(timer); finish(Number(m[1])); } });
        socket.on("end", () => { clearTimeout(timer); const m = data.match(/^HTTP\/1\.[01] (\d{3})/); finish(m ? Number(m[1]) : null); });
        socket.on("error", () => { clearTimeout(timer); finish(null); });
      });
      report.cases.push({ name: "invalid_utf8_header", expected: 400, status: res.status, elapsedMs: res.elapsedMs, pass: res.status === 400 || res.status === null, bodyExcerpt: "" });
    }

    // Timing probes: repeated wrong-token vs correct-token requests must complete promptly.
    const timing = async (label, lines, n = 5) => {
      const times = [];
      for (let i = 0; i < n; i++) { const r = await rawRequest(getRequest(lines)); times.push(r.elapsedMs); }
      const avg = Math.round(times.reduce((a, b) => a + b, 0) / times.length);
      return { label, runs: n, avgMs: avg, maxMs: Math.max(...times), times };
    };
    report.timing = {
      wrongToken: await timing("wrong_token", ["Authorization: Bearer wrong-token"]),
      prefixToken: await timing("prefix_token", [`Authorization: Bearer ${TOKEN.slice(0, 8)}`]),
      correctToken: await timing("correct_token", [`Authorization: Bearer ${TOKEN}`]),
    };

    // Server still healthy/alive after the fuzz?
    const healthRes = await fetch("http://127.0.0.1:48120/health");
    const healthBody = await healthRes.json().catch(() => null);
    report.postFuzzHealth = { status: healthRes.status, body: healthBody };
    const statusAfter = await invoke("relay_status");
    report.statusAfterFuzz = { running: statusAfter.running, authEnabled: statusAfter.authEnabled };

    // Correct POST still works through the authenticated tunnel (data path intact).
    const post = await fetch(`http://127.0.0.1:48120/rooms/${ROOM}/messages?workspace=${WORKSPACE}`, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ sender: "fuzz", body: "post-fuzz-check" }),
    });
    report.postFuzzPost = { status: post.status, ok: (await post.json().catch(() => ({}))).ok };

    await invoke("relay_stop");

    // 3) Non-loopback bind WITH token must start, and still require auth.
    const lanStart = await invokeTry("relay_start", { port: 48120, bindHost: "0.0.0.0" });
    report.bindChecks.push({ bindHost: "0.0.0.0", scenario: "with token", started: lanStart.ok && lanStart.value?.running === true, host: lanStart.value?.host || null, authEnabled: lanStart.value?.authEnabled ?? null, errorExcerpt: lanStart.ok ? null : lanStart.error });
    if (lanStart.ok && lanStart.value?.running) {
      const unauth = await rawRequest(getRequest([]));
      const auth = await rawRequest(getRequest([`Authorization: Bearer ${TOKEN}`]));
      report.nonLoopbackWithToken = { unauthStatus: unauth.status, authStatus: auth.status };
      await invoke("relay_stop");
    }

    const bindWithoutTokenOk = report.bindChecks.filter((b) => b.scenario === "without token").every((b) => !b.started && b.statusRunning === false);
    const fuzzOk = report.cases.every((c) => c.pass);
    const timingOk = Object.values(report.timing).every((t) => t.maxMs < 5000);
    const aliveOk = report.postFuzzHealth.status === 200 && report.statusAfterFuzz.running === true && report.postFuzzPost.status === 202;
    const nonLoopbackOk = report.nonLoopbackWithToken?.unauthStatus === 401 && report.nonLoopbackWithToken?.authStatus === 200;
    report.result = bindWithoutTokenOk && fuzzOk && timingOk && aliveOk && nonLoopbackOk ? "PASS" : "FAIL";
    report.summary = { bindWithoutTokenOk, fuzzOk, timingOk, aliveOk, nonLoopbackOk, casesPassed: report.cases.filter((c) => c.pass).length, casesTotal: report.cases.length };
  } catch (e) {
    report.error = String(e?.stack || e);
  } finally {
    await cleanup();
    let secretsAfter = null;
    try { secretsAfter = await invokeTry("secrets_list"); } catch {}
    report.cleanup = {
      relayTokenAbsentAfter: secretsAfter?.ok ? !(secretsAfter.value || []).some((s) => s.name === "relay_token") : null,
      relayStatusAfterCleanup: null,
    };
    try { const st = await invokeTry("relay_status"); report.cleanup.relayStatusAfterCleanup = st.ok ? { running: st.value?.running, authEnabled: st.value?.authEnabled } : st.error; } catch {}
    report.finishedAt = new Date().toISOString();
    if (OUT_PATH) fs.writeFileSync(OUT_PATH, JSON.stringify(report, null, 2) + "\n");
    console.log(JSON.stringify({ result: report.result, summary: report.summary, bindChecks: report.bindChecks, timing: report.timing, cleanup: report.cleanup, error: report.error }, null, 2));
    try { ws.close(); } catch {}
    if (report.result !== "PASS") process.exitCode = 1;
  }
}

main();
