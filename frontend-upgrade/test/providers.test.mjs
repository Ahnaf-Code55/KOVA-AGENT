import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PREVIEW_PROVIDERS,
  groupProviders,
  methodBadgeLabel,
} from '../src/providersCatalog.ts';

test('provider catalog covers subscriptions, OAuth, API keys, and local endpoints', () => {
  const grouped = groupProviders(PREVIEW_PROVIDERS);
  assert.ok(grouped.subscriptions.some((p) => p.id === 'claude-sub'));
  assert.ok(grouped.subscriptions.some((p) => p.id === 'codex-sub'));
  assert.ok(grouped.subscriptions.some((p) => p.id === 'gemini-sub' && p.authMethod === 'oauth'));
  assert.ok(grouped.subscriptions.some((p) => p.id === 'opencode-sub'));
  assert.ok(grouped.apiKeys.some((p) => p.id === 'anthropic-api' && p.secretName === 'anthropic_api_key'));
  assert.ok(grouped.apiKeys.some((p) => p.id === 'openai-api' && p.secretName === 'openai_api_key'));
  assert.ok(grouped.apiKeys.some((p) => p.id === 'openrouter-api' && p.secretName === 'openrouter_api_key'));
  assert.ok(grouped.apiKeys.some((p) => p.id === 'opencode-zen' && p.secretName === 'opencode_api_key'));
  for (const id of [
    'groq-api', 'deepseek-api', 'mistral-api', 'xai-api', 'together-api',
    'fireworks-api', 'perplexity-api', 'cerebras-api', 'nvidia-api',
    'github-models', 'dashscope-api', 'moonshot-api', 'tokenharbor-api', 'kilocode-api',
  ]) {
    assert.ok(grouped.apiKeys.some((p) => p.id === id), `missing built-in provider ${id}`);
  }
  assert.ok(grouped.local.some((p) => p.id === 'ollama-local'));
  assert.ok(grouped.local.some((p) => p.id === 'lmstudio-local'));
});

test('methodBadgeLabel labels every supported login method clearly', () => {
  assert.equal(methodBadgeLabel('subscription'), 'Subscription CLI');
  assert.equal(methodBadgeLabel('oauth'), 'OAuth CLI');
  assert.equal(methodBadgeLabel('api_key'), 'API key (Vault)');
  assert.equal(methodBadgeLabel('local'), 'Local (No key)');
});
