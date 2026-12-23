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
