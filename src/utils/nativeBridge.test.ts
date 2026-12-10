import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSecureStorageAdapter,
  getNativePlatform,
  initializeNativePlatform,
  requestNativeGoogleTokens,
} from '../platform/nativeBridge';

test('secure storage adapter forwards get, set, and remove operations', async () => {
  const values = new Map<string, string>();
  const calls: string[] = [];
  const adapter = createSecureStorageAdapter({
    async getItem(key: string) {
      calls.push(`get:${key}`);
      return values.get(key) ?? null;
    },
    async setItem(key: string, value: string) {
      calls.push(`set:${key}`);
      values.set(key, value);
    },
    async removeItem(key: string) {
      calls.push(`remove:${key}`);
      values.delete(key);
    },
  });

  await adapter.setItem('device', 'device-123');
  assert.equal(await adapter.getItem('device'), 'device-123');
  await adapter.removeItem('device');
  assert.equal(await adapter.getItem('device'), null);
  assert.deepEqual(calls, ['set:device', 'get:device', 'remove:device', 'get:device']);
});

test('non-native runtime retains web platform behavior', async () => {
  assert.equal(await initializeNativePlatform(), 'web');
  assert.equal(getNativePlatform(), 'web');
  assert.equal(await requestNativeGoogleTokens(), null);
});
