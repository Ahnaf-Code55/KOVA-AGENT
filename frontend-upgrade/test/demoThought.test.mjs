import test from 'node:test';
import assert from 'node:assert/strict';
import { demoThought } from '../src/demoThought.ts';

test('demo thought trace progresses and freezes its elapsed time on completion', () => {
  assert.deepEqual(demoThought('prepare'), { working: true, steps: ['Preparing local demo reply'] });
  assert.equal(demoThought('format').steps.length, 2);
  assert.deepEqual(demoThought('done', 1.75), {
    working: false, steps: ['Preparing local demo reply', 'Formatting demo response'], seconds: 1.75,
  });
});
