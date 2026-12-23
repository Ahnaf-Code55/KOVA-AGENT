'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');

test('Electron builder resolves a patched semver that handles long ranges', () => {
  const script = `
    const { createRequire } = require('node:module');
    const load = createRequire(require.resolve('app-builder-lib/package.json'));
    const semver = load('semver');
    if (!semver.gte(load('semver/package.json').version, '7.8.6')) throw new Error('unpatched semver');
    if (!semver.satisfies('1.2.3', '^1.0.0')) throw new Error('valid range rejected');
    for (const prefix of ['v', '=']) semver.validRange(prefix.repeat(64000));
  `;
  assert.doesNotThrow(() => execFileSync(process.execPath, ['-e', script], { timeout: 5000 }));
});
