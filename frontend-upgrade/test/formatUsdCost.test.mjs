import test from 'node:test';
import assert from 'node:assert/strict';
import { formatUsdCost } from '../src/formatUsdCost.ts';

test('displays zero and ordinary dollar amounts accurately', () => {
  const expected = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' });
  assert.equal(formatUsdCost(0), expected.format(0));
  assert.equal(formatUsdCost(12.34), expected.format(12.34));
});

test('does not show small positive costs as zero', () => {
  const expected = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 6 });
  assert.equal(formatUsdCost(0.0001), expected.format(0.0001));
  assert.equal(formatUsdCost(0.000001), expected.format(0.000001));
  assert.equal(formatUsdCost(0.0000001), `<${expected.format(0.000001)}`);
});


test('keeps sub-cent and threshold-edge USD values precise across views', () => {
  const expected = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 6 });
  assert.equal(formatUsdCost(0.0000014), expected.format(0.0000014));
  assert.equal(formatUsdCost(0.0000015), expected.format(0.0000015));
  assert.equal(formatUsdCost(0.0000009), `<${expected.format(0.000001)}`);
  assert.equal(formatUsdCost(0.0000999), expected.format(0.0000999));
  assert.equal(formatUsdCost(0.01), expected.format(0.01));
});

test('non-finite cost inputs render a neutral placeholder instead of NaN or Infinity', () => {
  assert.equal(formatUsdCost(Number.NaN), '\u2014');
  assert.equal(formatUsdCost(Number.POSITIVE_INFINITY), '\u2014');
  assert.equal(formatUsdCost(Number.NEGATIVE_INFINITY), '\u2014');
});

test('cost-bearing views use the shared USD formatter', async () => {
  const { readFileSync } = await import('node:fs');
  const { dirname, join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  for (const file of ['src/screens/Report.tsx', 'src/screens/OverviewBackend.tsx', 'src/screens/Diagnostics.tsx']) {
    const source = readFileSync(join(root, file), 'utf8');
    assert.match(source, /formatUsdCost/, `${file} must format costs through formatUsdCost`);
  }
});
