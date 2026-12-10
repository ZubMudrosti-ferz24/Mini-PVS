import test from 'node:test';
import assert from 'node:assert/strict';
import {
  configurePlatformStorageAdapter,
  platformStorageGet,
  platformStorageRemove,
  platformStorageSet,
} from '../platform/storage';

test('platform storage delegates asynchronous operations to the configured adapter', async () => {
  const values = new Map<string, string>();
  const restore = configurePlatformStorageAdapter({
    async getItem(key) { return values.get(key) ?? null; },
    async setItem(key, value) { values.set(key, value); },
    async removeItem(key) { values.delete(key); },
  });
  try {
    assert.equal(await platformStorageGet('session'), null);
    await platformStorageSet('session', 'session-token');
    assert.equal(await platformStorageGet('session'), 'session-token');
    await platformStorageRemove('session');
    assert.equal(await platformStorageGet('session'), null);
  } finally {
    restore();
  }
});
