import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_REF_TEXT, parseDiscovery, parseRefPreviews, validateRefText } from '../src/contextPreview.ts';

test('discovery validates the file list and total without retaining instruction contents', () => {
  const file = { path: 'AGENTS.md', bytes: 4, truncated: false, content: 'test' };
  assert.deepEqual(parseDiscovery({ totalBytes: 4, files: [file] }), {
    totalBytes: 4, files: [{ path: 'AGENTS.md', bytes: 4, truncated: false }],
  });
  assert.deepEqual(parseDiscovery({ totalBytes: 0, files: [] }), { totalBytes: 0, files: [] });
  for (const bad of [
    { totalBytes: 3, files: [file] },
    { totalBytes: 8, files: [file, file] },
    { totalBytes: 4, files: [{ ...file, path: 'other.md' }] },
    { totalBytes: 4, files: [{ ...file, content: null }] },
    { totalBytes: 30000, files: [] },
  ]) assert.throws(() => parseDiscovery(bad));
});

test('reference previews preserve successful text and hide backend error details', () => {
  const result = parseRefPreviews([
    { token: '@src/file.ts', ok: true, bytes: 4, content: 'test' },
    { token: '@missing.ts', ok: false, bytes: 0, content: 'not found at /private/path' },
    { token: '@blocked', ok: false, bytes: 0, content: 'blocked: path escapes repository root' },
  ]);
  assert.equal(result[0].content, 'test');
  assert.equal(result[1].content, 'Reference unavailable or outside the repository.');
  assert.match(result[2].content, /Blocked/);
  assert.throws(() => parseRefPreviews([{ token: '@x', ok: true, bytes: -1, content: '' }]));
  assert.throws(() => parseRefPreviews(Array(11).fill(result[0])));
  assert.equal(validateRefText('Review @diff'), 'Review @diff');
  assert.throws(() => validateRefText('x'.repeat(MAX_REF_TEXT + 1)));
  assert.throws(() => validateRefText('bad\0text'));
});
