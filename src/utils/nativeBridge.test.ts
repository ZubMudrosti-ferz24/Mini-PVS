import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSecureStorageAdapter,
  getNativePlatform,
  initializeNativePlatform,
  requestNativeGoogleTokens,
} from '../platform/nativeBridge';

test('secure storage adapter maps native plugin calls to platform storage', async () => {
  const values = new Map<string, string>();
  const calls: string[] = [];
  const adapter = createSecureStorageAdapter({
    async get({ key }) {
      calls.push(`get:${key}`);
      return { value: values.get(key) ?? null };
    },
    async set({ key, value }) {
      calls.push(`set:${key}`);
      values.set(key, value);
    },
    async remove({ key }) {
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
  assert.equal(initializeNativePlatform(), 'web');
  assert.equal(getNativePlatform(), 'web');
  assert.equal(await requestNativeGoogleTokens(), null);
});
