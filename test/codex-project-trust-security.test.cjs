'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');
const { preserveCodexProjectTrust } = loadTs('src/main/codexProjectTrust.ts');

test('preserves trust decisions and rejects prototype-polluting TOML', () => {
  const result = preserveCodexProjectTrust('', '[projects."/demo"]\ntrust_level = "trusted"\n');
  assert.match(result, /trust_level = "trusted"/);
  const malicious = '"b.c" = 1979-05-27T07:32:00Z\n[[\'"b\']]\n["b.c"]\n__proto__.__proto__.kova_test_marker = "yes"\n';
  assert.throws(() => preserveCodexProjectTrust('', malicious));
  assert.equal(Object.prototype.kova_test_marker, undefined);
});

test('retains existing global decisions and supports quoted Windows paths', () => {
  const global = '[projects."/demo"]\ntrust_level = "untrusted"\n';
  const worker = '[projects."/demo"]\ntrust_level = "trusted"\n[projects."C:\\\\work\\\\project"]\ntrust_level = "trusted"\n';
  const result = preserveCodexProjectTrust(global, worker);
  const { parse } = require('toml');
  assert.equal(parse(result).projects['/demo'].trust_level, 'untrusted');
  assert.equal(parse(result).projects['C:\\work\\project'].trust_level, 'trusted');
  assert.throws(() => preserveCodexProjectTrust('[broken', ''));
});
