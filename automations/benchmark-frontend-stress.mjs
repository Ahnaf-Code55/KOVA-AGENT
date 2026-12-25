#!/usr/bin/env node
/**
 * Reproducible frontend stress benchmark for Issue #114 (steps 3 & 4).
 * Consumes the throwaway fixtures from automations/seed-stress-data.py and
 * benchmarks the pure helpers used by Relay chat, Governor, Evals,
 * Diagnostics and Checkpoints. No live app data is read or written.
 *
 *   python automations/seed-stress-data.py --out /tmp/kova-stress-seed
 *   node automations/benchmark-frontend-stress.mjs --seed-dir /tmp/kova-stress-seed
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
function argValue(name, fallback) {
  const idx = args.indexOf(name);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}
const seedDir = path.resolve(argValue('--seed-dir', '/tmp/kova-stress-seed'));

async function loadTs(relativePath) {
  return import(pathToFileURL(path.join(repoRoot, relativePath)).href);
}

const relay = await loadTs('frontend-upgrade/src/relayChat.ts');
const governor = await loadTs('frontend-upgrade/src/governorEvals.ts');

let stressLimits = null;
try {
  stressLimits = await loadTs('frontend-upgrade/src/stressLimits.ts');
} catch {
  // Base-branch fallback so before/after runs use the same harness.
}

const fallbackCap = (items, limit) => {
  const safe = Number.isFinite(limit) ? Math.max(0, Math.min(1000, Math.floor(limit))) : 0;
  const total = items.length;
  const kept = items.slice(0, safe);
  return { items: kept, total, hidden: total - kept.length, truncated: total > kept.length };
};
const capList = stressLimits?.capList ?? fallbackCap;
const parseCheckpointList = stressLimits?.parseCheckpointList ?? ((value) => {
  if (!Array.isArray(value)) return [];
  return value.filter((item) => item && typeof item === 'object' && typeof item.id === 'string' && typeof item.commit === 'string' && typeof item.label === 'string' && typeof item.createdAt === 'number');
});
const detailPreview = stressLimits?.detailPreview ?? ((value, maxChars = 4000) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? null, null, 2);
  return { text: text.length > maxChars ? `${text.slice(0, maxChars)}…` : text, truncated: text.length > maxChars };
});

function readJson(relative) {
  return JSON.parse(readFileSync(path.join(seedDir, relative), 'utf8'));
}
function readJsonl(relative) {
  return readFileSync(path.join(seedDir, relative), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function benchmark(label, fn, iterations = 40) {
  for (let i = 0; i < 4; i += 1) fn();
  const samples = [];
  for (let i = 0; i < iterations; i += 1) {
    const start = performance.now();
    fn();
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  const median = samples[Math.floor(samples.length / 2)];
  const p95 = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.95))];
  return { label, iterations, medianMs: Number(median.toFixed(4)), p95Ms: Number(p95.toFixed(4)) };
}

const relayMessages = readJsonl('relay-messages.jsonl');
const reflections = readJson('reflections.json').reflections ?? [];
const evalRuns = readJson('eval-history.json').runs ?? [];
const auditEntries = readJsonl('audit.jsonl');
const checkpoints = Array.from({ length: 500 }, (_, index) => ({
  id: `cp-stress-${String(index).padStart(3, '0')}`,
  commit: `0123456789abcdef${String(index).padStart(6, '0')}`,
  label: `stress snapshot ${index}`,
  createdAt: Date.now() - index * 1000,
}));
const rooms = Array.from({ length: 64 }, (_, index) => `stress-room-${String(index).padStart(2, '0')}`);
const syntheticBuckets = Array.from({ length: 500 }, (_, index) => ({
  key: `agent-${index}`, turns: 3, inputTokens: 1000, outputTokens: 500, cacheReadTokens: 200, costUsd: 0.01,
}));

const cappedRelay = relay.mergeRelayMessages([], relayMessages, relay.RELAY_MAX_MESSAGES);
const matchedMessages = relay.searchRelayMessages(cappedRelay, 'timeout');
const cappedReflections = capList(reflections.filter(governor.isReflectionEntry), 25);
const cappedEvals = capList(evalRuns.filter(governor.isEvalRun), 50);
const cappedAudit = capList(auditEntries, 100);
const cappedBuckets = capList(syntheticBuckets, 50);
const cappedCheckpoints = capList(parseCheckpointList(checkpoints), 100);
const detailPreviewResult = detailPreview({ aggregate: 'stress', lines: auditEntries.slice(0, 80) }, 4000);

const results = [
  benchmark('Relay: merge 500 seeded messages → 200 cap', () => relay.mergeRelayMessages([], relayMessages, relay.RELAY_MAX_MESSAGES)),
  benchmark('Relay: search filtered messages (timeout)', () => relay.searchRelayMessages(cappedRelay, 'timeout'), 200),
  benchmark('Relay: filter 64 rooms', () => relay.filterRooms(rooms, 'room-5'), 200),
  benchmark('Relay: clear search returns 200 messages', () => relay.searchRelayMessages(cappedRelay, ''), 200),
  benchmark('Governor: validate/filter 200 reflections', () => reflections.filter(governor.isReflectionEntry)),
  benchmark('Governor: cap reflections to 25', () => capList(reflections.filter(governor.isReflectionEntry), 25)),
  benchmark('Evals: validate/filter 100 seeded runs', () => evalRuns.filter(governor.isEvalRun)),
  benchmark('Evals: cap history to 50 runs', () => capList(evalRuns.filter(governor.isEvalRun), 50)),
  benchmark('Diagnostics: cap 500 audit rows to 100', () => capList(auditEntries, 100)),
  benchmark('Diagnostics: cap 500 usage buckets to 50', () => capList(syntheticBuckets, 50)),
  benchmark('Diagnostics: truncate audit detail preview (<4 KB)', () => detailPreview({ aggregate: 'stress', lines: auditEntries.slice(0, 80) }, 4000)),
  benchmark('Checkpoints: parse/cap 500 snapshots to 100', () => capList(parseCheckpointList(checkpoints), 100)),
];

const counts = {
  relaySeedMessages: relayMessages.length,
  relayRenderedMessages: cappedRelay.length,
  relayMatchedMessages: matchedMessages.length,
  reflectionsSeed: reflections.length,
  reflectionsDisplayed: cappedReflections.items.length,
  evalsSeed: evalRuns.length,
  evalsDisplayed: cappedEvals.items.length,
  auditSeed: auditEntries.length,
  auditDisplayed: cappedAudit.items.length,
  usageBucketsDisplayed: cappedBuckets.items.length,
  checkpointsSeed: checkpoints.length,
  checkpointsDisplayed: cappedCheckpoints.items.length,
  detailPreviewBytes: detailPreviewResult.text.length,
};
const over500 = results.filter((result) => result.medianMs > 500).map((result) => result.label);
console.log(JSON.stringify({ seedDir, counts, results, over500 }, null, 2));
if (over500.length) {
  console.error(`Bottleneck(s) over 500ms: ${over500.join(', ')}`);
}
