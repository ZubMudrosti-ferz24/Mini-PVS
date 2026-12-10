import { Capacitor } from '@capacitor/core';
import { FirebaseAuthentication } from '@capacitor-firebase/authentication';
import { SecureStorage } from '@capnative/capacitor-secure-storage';
import {
  configurePlatformStorageAdapter,
  type PlatformStorageAdapter,
} from './storage';

export type NativePlatform = 'android' | 'windows';

let initialized = false;
let detectedPlatform: NativePlatform | 'web' = 'web';

export function createSecureStorageAdapter(
  storage: {
    get(options: { key: string }): Promise<{ value: string | null }>;
    set(options: { key: string; value: string }): Promise<void>;
    remove(options: { key: string }): Promise<void>;
  },
): PlatformStorageAdapter {
  return {
    async getItem(key) {
      const result = await storage.get({ key });
      return result.value;
    },
    setItem(key, value) {
      return storage.set({ key, value });
    },
    removeItem(key) {
      return storage.remove({ key });
    },
  };
}

/** Installs Android Keystore-backed storage before Firebase Auth or React is loaded. */
export function initializeNativePlatform(): NativePlatform | 'web' {
  if (initialized) return detectedPlatform;
  if (!Capacitor.isNativePlatform()) {
    initialized = true;
    return detectedPlatform;
  }

  const platform = Capacitor.getPlatform();
  if (platform !== 'android') {
    throw new Error(`Платформа "${platform}" пока не поддерживается Mini-PVS.`);
  }

  configurePlatformStorageAdapter(createSecureStorageAdapter(SecureStorage));
  detectedPlatform = 'android';
  initialized = true;
  return detectedPlatform;
}

export function getNativePlatform(): NativePlatform | 'web' {
  return detectedPlatform;
}

/** Native Google sign-in; the returned Google ID token is exchanged for Firebase JS Auth. */
export async function requestNativeGoogleTokens(): Promise<{ idToken: string } | null> {
  if (detectedPlatform === 'web') return null;
  const result = await FirebaseAuthentication.signInWithGoogle();
  const idToken = result.credential?.idToken;
  if (!idToken || !idToken.trim()) {
    throw new Error('Google Sign-In не вернул ID-токен. Проверьте Android OAuth SHA-1/SHA-256.');
  }
  return { idToken };
}

export async function signOutNativeAuth(): Promise<void> {
  if (detectedPlatform !== 'android') return;
  await FirebaseAuthentication.signOut();
}
