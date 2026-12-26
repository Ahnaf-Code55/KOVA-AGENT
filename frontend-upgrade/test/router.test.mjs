import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const mod = await import(pathToFileURL(path.resolve('src/governorEvals.ts')).href);

const ROUTE = {
  id: 'chutes-deepseek-v4.1-flash',
  provider: 'chutes',
  model: 'deepseek-v4.1-flash-1214',
  tier: 'fast',
  inputCostPerM: 0.35,
  outputCostPerM: 1.4,
  secretName: 'chutes_api_key',
  enabled: true,
  priority: 10,
  maxContextTokens: 128000,
};

const ROUTER_CONFIG = {
  version: 1,
  defaultTier: 'fast',
  autoEscalateAfterFailures: 2,
  routes: [
    ROUTE,
    { ...ROUTE, id: 'gemini-balanced', provider: 'gemini', model: 'gemini-2.5-pro', tier: 'balanced', priority: 20 },
  ],
};

test('isRouteConfig accepts a Rust RouteEntry-shaped route config', () => {
  assert.equal(mod.isRouteConfig(ROUTE), true);
});

test('isRouteConfig rejects invalid tier', () => {
  assert.equal(mod.isRouteConfig({ ...ROUTE, tier: 'bogus' }), false);
});

test('isRouteConfig rejects missing fields', () => {
  assert.equal(mod.isRouteConfig({ ...ROUTE, id: '' }), false);
  assert.equal(mod.isRouteConfig({ ...ROUTE, provider: '' }), false);
  assert.equal(mod.isRouteConfig({ ...ROUTE, model: '' }), false);
  assert.equal(mod.isRouteConfig({ ...ROUTE, inputCostPerM: -1 }), false);
  assert.equal(mod.isRouteConfig({ ...ROUTE, maxContextTokens: 0 }), false);
  assert.equal(mod.isRouteConfig({ tier: 'fast' }), false);
});

test('isRouterConfig validates the backend RouterConfig with a RouteConfig[] array', () => {
  assert.equal(mod.isRouterConfig(ROUTER_CONFIG), true);
  assert.equal(mod.isRouterConfig({ ...ROUTER_CONFIG, routes: [] }), true);
});

test('isRouterConfig rejects the old route-map shape and invalid routes inside the array', () => {
  assert.equal(mod.isRouterConfig({ routes: { fast: { tier: 'fast', priority: 1, enabled: true } } }), false);
  assert.equal(mod.isRouterConfig({ ...ROUTER_CONFIG, routes: [{ ...ROUTE, tier: 'bogus' }] }), false);
  assert.equal(mod.isRouterConfig({ ...ROUTER_CONFIG, defaultTier: 'bogus' }), false);
});

test('isRouterSelectResult accepts a backend RouteDecision', () => {
  const res = {
    selected: ROUTE,
    requestedTier: 'fast',
    fallbackChain: ['chutes-deepseek-v4.1-flash', 'opencode-free-flash'],
    skippedProviders: [],
    estimatedCostUsd: 0.0012,
    escalated: false,
    reason: 'selected fast',
  };
  assert.equal(mod.isRouterSelectResult(res), true);
});

test('isRouterSelectResult rejects missing fields', () => {
  assert.equal(mod.isRouterSelectResult({ selectedRoute: 'fast' }), false);
  assert.equal(mod.isRouterSelectResult({}), false);
});

test('isRouterEstimateResult accepts a backend CostEstimate', () => {
  const res = { routeId: ROUTE.id, inputTokens: 1000, outputTokens: 500, estimatedCostUsd: 0.25 };
  assert.equal(mod.isRouterEstimateResult(res), true);
});

test('isRouterEstimateResult rejects negative tokens and the old shape', () => {
  assert.equal(mod.isRouterEstimateResult({
    routeId: ROUTE.id, inputTokens: -1, outputTokens: 0, estimatedCostUsd: 0,
  }), false);
  assert.equal(mod.isRouterEstimateResult({
    model: 'x', route: 'fast', tier: 'fast', inputTokens: 1, outputTokens: 1, estimatedCostUsd: 0,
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

test('parseRouterConfig accepts the backend payload and throws on malformed', () => {
  assert.deepEqual(mod.parseRouterConfig(ROUTER_CONFIG), ROUTER_CONFIG);
  assert.throws(() => mod.parseRouterConfig({ routes: { fast: { tier: 'bogus', priority: 1, enabled: true } } }), /malformed/i);
  assert.throws(() => mod.parseRouterConfig({ ...ROUTER_CONFIG, routes: [{ ...ROUTE, tier: 'bogus' }] }), /malformed/i);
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
