import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildKitDownloadFilename,
  classifyKitKind,
  extractKitsFromOutput,
  formatJsonKit,
  isKitItem,
  mergeKits,
  parseCsvRows,
  parseMarkdownBlocks,
  svgDataUri,
} from '../src/kits.ts';

test('extractKitsFromOutput captures rich blocks and substantial code blocks only', () => {
  const output = [
    'Here is a tiny snippet:',
    '```bash',
    'npm test',
    '```',
    'And a doc:',
    '```markdown',
    '# Release Plan',
    '- Ship Kits',
    '```',
    'And a component:',
    '```tsx title="Counter card"',
    'export function Counter() {',
    '  const count = 0;',
    '  return <div>{count}</div>;',
    '}',
    '```',
  ].join('\n');

  const kits = extractKitsFromOutput(output, 't1', 'build a counter', 1000);
  assert.equal(kits.length, 2);
  assert.equal(kits[0].kind, 'markdown');
  assert.equal(kits[0].title, 'Release Plan');
  assert.equal(kits[1].kind, 'code');
  assert.equal(kits[1].title, 'Counter card');
  assert.equal(buildKitDownloadFilename(kits[1]), 'counter-card.tsx');
});

test('classifyKitKind infers HTML and SVG even without fence language', () => {
  assert.equal(classifyKitKind('', '<!doctype html><html><body>Hi</body></html>'), 'html');
  assert.equal(classifyKitKind('', '<svg viewBox="0 0 10 10"></svg>'), 'svg');
  assert.equal(classifyKitKind('csv', 'a,b\n1,2'), 'csv');
});

test('mergeKits bumps version on content change and orders newest first', () => {
  const v1 = { id: 'k1', title: 'Spec', kind: 'markdown', language: 'md', content: '# A', createdAtMs: 10, version: 1 };
  const v2 = { ...v1, content: '# B', createdAtMs: 20 };
  const merged = mergeKits([v1], [v2]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].version, 2);
  assert.equal(isKitItem(merged[0]), true);
  assert.equal(isKitItem({ id: '', title: 'bad' }), false);
});

test('CSV, JSON, Markdown, and SVG helpers stay pure and reject unsafe SVG', () => {
  assert.deepEqual(parseCsvRows('name,role\n"Maya, L",Eng\nRafi,QA'), {
    headers: ['name', 'role'],
    rows: [['Maya, L', 'Eng'], ['Rafi', 'QA']],
  });
  assert.equal(formatJsonKit('{"a":1}').ok, true);
  assert.equal(formatJsonKit('{bad').ok, false);
  const blocks = parseMarkdownBlocks('# Hi\n\n- one\n- two\n\n> note\n\n---');
  assert.deepEqual(blocks.map(b => b.type), ['h', 'ul', 'quote', 'hr']);
  assert.ok(svgDataUri('<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg>')?.startsWith('data:image/svg+xml'));
  assert.equal(svgDataUri('<svg><script>alert(1)</script></svg>'), null);
  assert.equal(svgDataUri('<svg onload="alert(1)"></svg>'), null);
});
