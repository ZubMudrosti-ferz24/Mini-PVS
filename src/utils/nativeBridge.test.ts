import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getNativePlatform,
  initializeNativePlatform,
  requestNativeGoogleTokens,
} from '../platform/nativeBridge';
import { platformStorageGet, platformStorageSet } from '../platform/storage';

test('native bridge installs OS storage before application initialization', async () => {
  const values = new Map<string, string>();
  const bridge = {
    platform: 'android' as const,
    secureStorage: {
      async getItem(key: string) { return values.get(key) ?? null; },
      async setItem(key: string, value: string) { values.set(key, value); },
      async removeItem(key: string) { values.delete(key); },
    },
    auth: {
      async signInWithGoogle() {
        return { idToken: 'google-id-token', accessToken: 'google-access-token' };
      },
    },
  };

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { __MINIPVS_NATIVE__: bridge },
  });

  try {
    assert.equal(initializeNativePlatform(), 'android');
    assert.equal(getNativePlatform(), 'android');
    await platformStorageSet('device', 'device-123');
    assert.equal(await platformStorageGet('device'), 'device-123');
    assert.deepEqual(await requestNativeGoogleTokens(), {
      idToken: 'google-id-token',
      accessToken: 'google-access-token',
    });
  } finally {
    delete (globalThis as typeof globalThis & { window?: unknown }).window;
  }
});
