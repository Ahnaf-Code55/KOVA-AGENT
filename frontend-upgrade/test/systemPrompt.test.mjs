import test from 'node:test';
import assert from 'node:assert/strict';
import {
  composeSystemPrompt,
  DEFAULT_SYSTEM_PROMPT,
  defaultSystemPromptConfig,
  isAllowedPromptFile,
  MAX_PROMPT_PART_CHARS,
  normalizeSystemPromptConfig,
} from '../src/systemPrompt.ts';

test('system prompt config defaults, clamping, and file validation work cleanly', () => {
  const def = defaultSystemPromptConfig();
  assert.equal(def.customEnabled, false);
  assert.equal(composeSystemPrompt(def), null);

  assert.equal(isAllowedPromptFile('AGENTS.md'), true);
  assert.equal(isAllowedPromptFile('rules.markdown'), true);
  assert.equal(isAllowedPromptFile('notes.txt'), true);
  assert.equal(isAllowedPromptFile('script.sh'), false);

  const normalized = normalizeSystemPromptConfig({
    customEnabled: true,
    customPrompt: 'Be concise.\0Extra',
    mdEnabled: true,
    mdFilename: '../../AGENTS.md',
    mdPrompt: 'x'.repeat(MAX_PROMPT_PART_CHARS + 50),
  });
  assert.equal(normalized.mdFilename, 'AGENTS.md');
  assert.equal(normalized.mdPrompt.length, MAX_PROMPT_PART_CHARS);
  assert.ok(!normalized.customPrompt.includes('\0'));

  const composedCustom = composeSystemPrompt({
    ...def,
    customEnabled: true,
    customPrompt: 'Use Rust idioms.',
  });
  assert.equal(composedCustom, 'Use Rust idioms.');

  const composedMd = composeSystemPrompt({
    ...def,
    mdEnabled: true,
    mdFilename: 'CLAUDE.md',
    mdPrompt: 'Always write tests.',
  });
  assert.ok(composedMd?.includes(DEFAULT_SYSTEM_PROMPT));
  assert.ok(composedMd?.includes('CLAUDE.md'));
  assert.ok(composedMd?.includes('Always write tests.'));
});
