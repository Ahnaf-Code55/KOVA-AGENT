import test from 'node:test';
import assert from 'node:assert/strict';
import { expandAtMentions, parsePromptToken, splitSlashCommand, stripContextHints } from '../src/promptTokens.ts';

test('parsePromptToken supports slash, @, colon IDs, and mid-string caret', () => {
  assert.deepEqual(parsePromptToken('/br'), { kind: 'slash', query: 'br', start: 0, end: 3 });
  assert.deepEqual(parsePromptToken('check @mcp:git'), { kind: 'at', query: 'mcp:git', start: 6, end: 14 });
  assert.deepEqual(parsePromptToken('ask @web please', 8), { kind: 'at', query: 'web', start: 4, end: 8 });
  assert.equal(parsePromptToken('https://example.com/path'), null);
  assert.equal(parsePromptToken('email@domain.com'), null);
});

test('splitSlashCommand parses standalone commands and trailing arguments', () => {
  assert.deepEqual(splitSlashCommand('/browser'), { cmd: '/browser', rest: '' });
  assert.deepEqual(splitSlashCommand('  /Settings  '), { cmd: '/settings', rest: '' });
  assert.deepEqual(splitSlashCommand('/browser check https://example.com'), {
    cmd: '/browser',
    rest: 'check https://example.com',
  });
  assert.equal(splitSlashCommand('hello /browser'), null);
});

test('expandAtMentions adds concise routing hints for @ mentions without mutating plain text', () => {
  assert.equal(expandAtMentions('hello world'), 'hello world');
  const git = expandAtMentions('@git what changed?');
  assert.match(git, /Workspace context hints/);
  assert.match(git, /git status/);
  const mcp = expandAtMentions('@mcp:github list open PRs');
  assert.match(mcp, /enabled MCP server 'github'/);
  const browser = expandAtMentions('@browser read this tab');
  assert.match(browser, /browser_tabs/);
  assert.equal(expandAtMentions(browser), browser);
  assert.equal(stripContextHints(`${browser}\n\n[Workspace context hints: dup]`), '@browser read this tab');
});
