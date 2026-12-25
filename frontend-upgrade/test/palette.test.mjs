import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/tokens.css', import.meta.url), 'utf8');
const declarations = block => Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, key, value]) => [key, value]));
const light = declarations(css.split(':root {')[1].split('\n}')[0]);
const dark = { ...light, ...declarations(css.split('[data-theme="dark"] {')[1].split('\n}')[0]) };
function resolve(tokens, key) {
  const value = tokens[key];
  const ref = /^var\((--[\w-]+)\)$/.exec(value);
  return ref ? resolve(tokens, ref[1]) : value;
}
function luminance(hex) {
  const rgb = hex.slice(1).match(/../g).map(channel => {
    const n = parseInt(channel, 16) / 255;
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  });
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
}
function contrast(a, b) {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

test('KOVA palette and readable text pairs hold in both themes', () => {
  assert.deepEqual(['50','100','200','300','400','500','600'].map(n => light['--blue-' + n]),
    ['#edf2fb','#e2eafc','#d7e3fc','#ccdbfd','#c1d3fe','#b6ccfe','#abc4ff']);
  for (const tokens of [light, dark]) {
    for (const surface of ['--bg', '--surface', '--soft', '--shell-active']) {
      assert.ok(contrast(resolve(tokens, '--focus'), resolve(tokens, surface)) >= 3, 'focus ring on ' + surface);
    }
    for (const [ink, surface] of [['--text','--bg'], ['--muted','--surface'], ['--accent-ink','--accent'], ['--shell-muted','--sidebar'], ['--shell-mark','--shell-active']]) {
      assert.ok(contrast(resolve(tokens, ink), resolve(tokens, surface)) >= 4.5, ink + ' on ' + surface);
    }
  }
});
