import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const mod = await import(pathToFileURL(path.resolve('src/governorEvals.ts')).href);

test('isRouteConfig accepts valid route config', () => {
  const cfg = { tier: 'fast', priority: 1, enabled: true, secretName: 'my_key' };
  assert.equal(mod.isRouteConfig(cfg), true);
});

test('isRouteConfig rejects invalid tier', () => {
  assert.equal(mod.isRouteConfig({ tier: 'bogus', priority: 1, enabled: true }), false);
});

test('isRouteConfig rejects missing fields', () => {
  assert.equal(mod.isRouteConfig({ tier: 'fast' }), false);
  assert.equal(mod.isRouteConfig({ priority: 1, enabled: true }), false);
});

test('isRouterConfig validates routes map', () => {
  const cfg = {
    routes: {
      fast: { tier: 'fast', priority: 1, enabled: true },
      balanced: { tier: 'balanced', priority: 2, enabled: true },
    },
  };
  assert.equal(mod.isRouterConfig(cfg), true);
});

test('isRouterConfig rejects invalid route inside', () => {
  assert.equal(mod.isRouterConfig({ routes: { fast: { tier: 'bogus', priority: 1, enabled: true } } }), false);
});

test('isRouterSelectResult accepts valid result', () => {
  const res = {
    selectedRoute: 'fast',
    fallbackChain: ['fast', 'balanced'],
    skippedProviders: [],
    escalated: false,
    reason: 'selected fast',
  };
  assert.equal(mod.isRouterSelectResult(res), true);
});

test('isRouterSelectResult rejects missing fields', () => {
  assert.equal(mod.isRouterSelectResult({ selectedRoute: 'fast' }), false);
});

test('isRouterEstimateResult accepts valid estimate', () => {
  const res = {
    model: 'claude-3-5-sonnet',
    route: 'fast',
    tier: 'fast',
    inputTokens: 1000,
    outputTokens: 500,
    estimatedCostUsd: 0.25,
  };
  assert.equal(mod.isRouterEstimateResult(res), true);
});

test('isRouterEstimateResult rejects negative tokens', () => {
  assert.equal(mod.isRouterEstimateResult({
    model: 'x', route: 'fast', tier: 'fast',
    inputTokens: -1, outputTokens: 0, estimatedCostUsd: 0,
  }), false);
});

test('isAgentCardMatchResult accepts valid match', () => {
  const res = {
    skill: 'code',
    winningAgent: 'atlas',
    candidates: [
      { agentId: 'atlas', skills: ['code'], healthy: true, currentLoad: 5 },
      { agentId: 'forge', skills: ['build'], healthy: false, currentLoad: 0 },
    ],
    reason: 'agent atlas is healthy and matches skill code',
  };
  assert.equal(mod.isAgentCardMatchResult(res), true);
});

test('isAgentCardMatchResult accepts null winningAgent', () => {
  const res = {
    skill: 'code',
    winningAgent: null,
    candidates: [],
    reason: 'no match',
  };
  assert.equal(mod.isAgentCardMatchResult(res), true);
});

test('isRunnerRetryPlanResult accepts valid plan', () => {
  const res = {
    taskId: 'task-42',
    retryRecommended: true,
    maxAttempts: 6,
    plan: [
      { attempt: 1, route: 'fast', action: 'retry_on_same_route', reason: 'attempt 1: retry on primary route fast' },
    ],
    topReflections: ['increase timeout'],
    escalatedRoute: 'balanced',
  };
  assert.equal(mod.isRunnerRetryPlanResult(res), true);
});

test('isRunnerRetryPlanResult accepts null escalatedRoute', () => {
  const res = {
    taskId: 'task-42',
    retryRecommended: true,
    maxAttempts: 6,
    plan: [],
    topReflections: [],
    escalatedRoute: null,
  };
  assert.equal(mod.isRunnerRetryPlanResult(res), true);
});

test('parseRouterConfig throws on malformed', () => {
  assert.throws(() => mod.parseRouterConfig({ routes: { fast: { tier: 'bogus', priority: 1, enabled: true } } }), /malformed/i);
});

test('parseRouterSelectResult throws on malformed', () => {
  assert.throws(() => mod.parseRouterSelectResult({}), /malformed/i);
});

test('parseAgentCardMatchResult throws on malformed', () => {
  assert.throws(() => mod.parseAgentCardMatchResult({ skill: 'x' }), /malformed/i);
});

test('parseRunnerRetryPlanResult throws on malformed', () => {
  assert.throws(() => mod.parseRunnerRetryPlanResult({}), /malformed/i);
});
