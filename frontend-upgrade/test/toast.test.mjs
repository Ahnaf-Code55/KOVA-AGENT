import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TOAST_CATEGORY_META,
  defaultToastPrefs,
  dismissToast,
  enqueueToast,
  shouldShowToast,
} from '../src/toastLogic.ts';

test('toast preferences include all four categories and gate visibility cleanly', () => {
  assert.deepEqual(
    TOAST_CATEGORY_META.map(m => m.id),
    ['response_finished', 'question_permission', 'research_complete', 'product_updates'],
  );
  const prefs = defaultToastPrefs();
  assert.equal(shouldShowToast('response_finished', prefs), true);
  assert.equal(shouldShowToast('question_permission', prefs), true);
  assert.equal(shouldShowToast('research_complete', prefs), true);
  assert.equal(shouldShowToast('product_updates', prefs), true);
  prefs.product_updates = false;
  assert.equal(shouldShowToast('product_updates', prefs), false);
});

test('enqueueToast deduplicates, bounds length, and dismissToast removes by id', () => {
  const mk = (id) => ({ id, category: 'response_finished', title: id, createdAtMs: 1 });
  let list = [];
  for (const id of ['a', 'b', 'c', 'd', 'e']) list = enqueueToast(list, mk(id), 4);
  assert.deepEqual(list.map(t => t.id), ['b', 'c', 'd', 'e']);
  list = enqueueToast(list, mk('b'), 4);
  assert.deepEqual(list.map(t => t.id), ['c', 'd', 'e', 'b']);
  list = dismissToast(list, 'e');
  assert.deepEqual(list.map(t => t.id), ['c', 'd', 'b']);
});
