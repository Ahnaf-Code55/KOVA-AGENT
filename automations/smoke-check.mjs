#!/usr/bin/env node
// KOVA AGENT end-to-end smoke helper.
// Probes ox-ctx --doctor and the loopback health endpoints of a RUNNING app.
// It never starts, stops, or mutates KOVA services.
//
// Usage:
//   node automations/smoke-check.mjs [--strict] [--origin <origin>]
//     [--sse-port 48125] [--relay-port 48120] [--webhook-port 47821]
//     [--ox-ctx <path>]

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");

function parseArgs(argv) {
  const opts = {
    strict: false,
    origin: "http://127.0.0.1:5173",
    ssePort: 48125,
    relayPort: 48120,
    webhookPort: 47821,
    oxCtxBin:
      process.env.OX_CTX_BIN ||
      path.join(REPO_ROOT, "src-tauri", "target", "debug", process.platform === "win32" ? "ox-ctx.exe" : "ox-ctx"),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--strict") opts.strict = true;
    else if (arg === "--origin") opts.origin = argv[++i];
    else if (arg === "--sse-port") opts.ssePort = Number(argv[++i]);
    else if (arg === "--relay-port") opts.relayPort = Number(argv[++i]);
    else if (arg === "--webhook-port") opts.webhookPort = Number(argv[++i]);
    else if (arg === "--ox-ctx") opts.oxCtxBin = argv[++i];
    else if (arg === "--help" || arg === "-h") {
      console.log("usage: node automations/smoke-check.mjs [--strict] [--origin <url>] [--sse-port N] [--relay-port N] [--webhook-port N] [--ox-ctx <path>]");
      process.exit(0);
    } else {
      console.error(`unknown argument: ${arg}`);
      process.exit(2);
    }
  }
  return opts;
}

class SkipCheck extends Error {}

function isConnectionRefused(error) {
  return (
    error?.code === "ECONNREFUSED" ||
    error?.cause?.code === "ECONNREFUSED" ||
    Boolean(error?.cause?.errors?.some((nested) => nested?.code === "ECONNREFUSED"))
  );
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 3000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (error?.name === "AbortError" || isConnectionRefused(error)) {
      const reason = error?.name === "AbortError" ? "timed out" : "connection refused";
      throw new SkipCheck(`${url} unavailable (${reason}); is the service started in the app?`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function readJson(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`expected JSON, got: ${text.slice(0, 120)}`);
  }
}

const checks = [];
function record(name, status, detail) {
  checks.push({ name, status, detail });
  const icon = status === "PASS" ? "PASS" : status === "SKIP" ? "SKIP" : "FAIL";
  console.log(`${icon}  ${name}${detail ? ` — ${detail}` : ""}`);
}

async function runCheck(name, fn) {
  try {
    const detail = await fn();
    record(name, "PASS", detail);
  } catch (error) {
    if (error instanceof SkipCheck) record(name, "SKIP", error.message);
    else record(name, "FAIL", error?.message || String(error));
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  await runCheck("ox-ctx --doctor", () => {
    if (!existsSync(opts.oxCtxBin)) {
      throw new SkipCheck(`binary not found at ${opts.oxCtxBin} (run cargo build --manifest-path src-tauri/Cargo.toml --bin ox-ctx)`);
    }
    const result = spawnSync(opts.oxCtxBin, ["--doctor"], { encoding: "utf8", timeout: 15000 });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`exit ${result.status}: ${(result.stderr || result.stdout || "").trim().slice(0, 160)}`);
    const lines = (result.stdout || "").trim().split(/\r?\n/);
    return lines[0] || "doctor ok";
  });

  await runCheck("SSE health (127.0.0.1:48125)", async () => {
    const response = await fetchWithTimeout(`http://127.0.0.1:${opts.ssePort}/health`);
    const body = await readJson(response);
    if (response.status !== 200 || body.ok !== true || body.running !== true) {
      throw new Error(`unexpected response ${response.status}: ${JSON.stringify(body)}`);
    }
    return `running=true port=${body.port} subscribers=${body.subscribers} buffered=${body.buffered}`;
  });

  await runCheck("SSE /events stream", async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    try {
      const response = await fetch(`http://127.0.0.1:${opts.ssePort}/events`, {
        headers: { Accept: "text/event-stream", Origin: opts.origin },
        signal: controller.signal,
      });
      const contentType = response.headers.get("content-type") || "";
      if (response.status === 200 && contentType.startsWith("text/event-stream")) {
        await response.body?.cancel().catch(() => {});
        return `200 text/event-stream origin=${opts.origin}`;
      }
      const text = await response.text().catch(() => "");
      throw new Error(`expected 200 text/event-stream, got ${response.status} ${contentType} ${text.slice(0, 100)}`);
    } catch (error) {
      if (error?.name === "AbortError") throw new SkipCheck("events stream timed out before headers");
      if (isConnectionRefused(error)) {
        throw new SkipCheck(`127.0.0.1:${opts.ssePort} unavailable; is the event stream started in the app?`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  });

  await runCheck("SSE disallowed Origin rejected", async () => {
    const response = await fetchWithTimeout(`http://127.0.0.1:${opts.ssePort}/events`, {
      headers: { Accept: "text/event-stream", Origin: "http://smoke.invalid" },
    });
    await response.body?.cancel().catch(() => {});
    if (response.status !== 403) throw new Error(`expected 403 for unlisted Origin, got ${response.status}`);
    return "403 for unlisted Origin";
  });

  await runCheck("relay health (127.0.0.1:48120)", async () => {
    const response = await fetchWithTimeout(`http://127.0.0.1:${opts.relayPort}/health`);
    const body = await readJson(response);
    if (response.status !== 200 || body.ok !== true || body.service !== "kova-agent-relay-rust") {
      throw new Error(`unexpected response ${response.status}: ${JSON.stringify(body)}`);
    }
    return `service=${body.service}`;
  });

  await runCheck("webhook health (127.0.0.1:47821)", async () => {
    const response = await fetchWithTimeout(`http://127.0.0.1:${opts.webhookPort}/health`);
    const body = await readJson(response);
    if (response.status !== 200 || body.ok !== true || body.backend !== "rust") {
      throw new Error(`unexpected response ${response.status}: ${JSON.stringify(body)}`);
    }
    return `backend=${body.backend}`;
  });

  const pass = checks.filter((c) => c.status === "PASS").length;
  const fail = checks.filter((c) => c.status === "FAIL").length;
  const skip = checks.filter((c) => c.status === "SKIP").length;
  console.log(`\nsummary: ${pass} pass, ${fail} fail, ${skip} skip${opts.strict ? " (strict)" : ""}`);
  if (fail > 0 || (opts.strict && skip > 0)) process.exit(1);
}

main().catch((error) => {
  console.error(`smoke-check error: ${error?.message || error}`);
  process.exit(1);
});
