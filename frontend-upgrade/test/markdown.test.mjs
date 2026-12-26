import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMarkdownBlocks, KOVA_THINKING_VERBS, pickThinkingVerb } from '../src/components/outputLogic.ts';

test('parseMarkdownBlocks handles headings, lists, quotes, code fences, and streaming blocks', () => {
  const md = [
    '# Overview',
    '',
    'Hello **world** with `code`.',
    '',
    '- First item',
    '- Second item',
    '',
    '1. Step one',
    '2. Step two',
    '',
    '> Note line',
    '',
    '```ts',
    'const x = 1;',
  ].join('\n');

  const blocks = parseMarkdownBlocks(md);
  assert.equal(blocks[0].kind, 'heading');
  assert.equal(blocks[1].kind, 'p');
  assert.equal(blocks[2].kind, 'ul');
  assert.equal(blocks[2].items.length, 2);
  assert.equal(blocks[3].kind, 'ol');
  assert.equal(blocks[3].items.length, 2);
  assert.equal(blocks[4].kind, 'quote');
  assert.equal(blocks[5].kind, 'code');
  assert.equal(blocks[5].lang, 'ts');
  assert.equal(blocks[5].code, 'const x = 1;');
});

test('KOVA thinking verbs are distinct, non-empty, and rotate cleanly', () => {
  assert.ok(KOVA_THINKING_VERBS.length >= 8);
  assert.equal(new Set(KOVA_THINKING_VERBS).size, KOVA_THINKING_VERBS.length);
  for (const verb of KOVA_THINKING_VERBS) {
    assert.ok(verb.length >= 4);
    assert.ok(!/gobbl|boogi|combobulat/i.test(verb));
  }
  assert.equal(pickThinkingVerb(0), KOVA_THINKING_VERBS[0]);
  assert.equal(pickThinkingVerb(KOVA_THINKING_VERBS.length), KOVA_THINKING_VERBS[0]);
});
