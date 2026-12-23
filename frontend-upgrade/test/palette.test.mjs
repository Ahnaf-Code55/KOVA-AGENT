import test from 'node:test';
import assert from 'node:assert/strict';
import { filterPalettePages, nextPaletteIndex } from '../src/paletteNavigation.ts';

test('palette search ignores case and surrounding whitespace', () => {
  assert.deepEqual(filterPalettePages(['People', 'Tasks'], '  PEO '), ['People']);
  assert.deepEqual(filterPalettePages(['People'], 'missing'), []);
});

test('palette selection wraps and handles empty results', () => {
  assert.equal(nextPaletteIndex(0, -1, 3), 2);
  assert.equal(nextPaletteIndex(2, 1, 3), 0);
  assert.equal(nextPaletteIndex(0, 1, 0), 0);
});
