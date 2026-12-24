import test from 'node:test';
import assert from 'node:assert/strict';
import { safeGetItem, safeSetItem } from '../src/storage.ts';

function memoryStorage(seed = {}) {
  const values = new Map(Object.entries(seed));
  return {
    values,
    getItem(key) {
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      values.set(key, value);
    },
  };
}

test('safe storage reads and writes compatible preference keys', () => {
  const storage = memoryStorage({ 'office-x-theme': 'dark', 'kova-relay-sender': 'Ahnaf' });

  assert.equal(safeGetItem('office-x-theme', storage), 'dark');
  assert.equal(safeGetItem('kova-relay-sender', storage), 'Ahnaf');
  assert.equal(safeGetItem('missing', storage), null);
  assert.equal(safeSetItem('office-x-theme', 'light', storage), true);
  assert.equal(storage.values.get('office-x-theme'), 'light');
});

test('safe storage handles missing, throwing and quota-failing storage', () => {
  const throwingGet = {
    getItem() {
      throw new Error('SecurityError');
    },
    setItem() {},
  };
  const throwingSet = {
    getItem() { return null; },
    setItem() {
      throw new Error('QuotaExceededError');
    },
  };
  const throwingStorageAccess = new Proxy({}, {
    get() {
      throw new Error('SecurityError');
    },
  });

  assert.equal(safeGetItem('office-x-theme', throwingGet), null);
  assert.equal(safeSetItem('office-x-theme', 'dark', throwingSet), false);
  assert.equal(safeGetItem('office-x-theme', throwingStorageAccess), null);
  assert.equal(safeSetItem('office-x-theme', 'dark', throwingStorageAccess), false);
  assert.equal(safeGetItem('office-x-theme', null), null);
  assert.equal(safeSetItem('office-x-theme', 'dark', null), false);
  assert.equal(safeGetItem('office-x-theme', {}), null);
  assert.equal(safeSetItem('office-x-theme', 'dark', {}), false);
});

test('safe storage rejects unexpected stored values and invalid arguments', () => {
  const unexpected = {
    getItem(key) {
      if (key === 'object') return { theme: 'dark' };
      if (key === 'number') return 123;
      if (key === 'boolean') return true;
      return undefined;
    },
    setItem() {},
  };

  assert.equal(safeGetItem('object', unexpected), null);
  assert.equal(safeGetItem('number', unexpected), null);
  assert.equal(safeGetItem('boolean', unexpected), null);
  assert.equal(safeGetItem('undefined', unexpected), null);
  assert.equal(safeGetItem(123, memoryStorage()), null);
  assert.equal(safeSetItem('office-x-theme', 123, memoryStorage()), false);
});

test('theme and relay sender migrations tolerate broken global localStorage', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() {
      throw new Error('SecurityError');
    },
  });
  try {
    assert.equal(safeGetItem('office-x-theme'), null);
    assert.equal(safeSetItem('office-x-theme', 'dark'), false);
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  }
});
