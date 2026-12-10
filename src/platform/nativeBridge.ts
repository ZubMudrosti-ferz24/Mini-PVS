import {
  configurePlatformStorageAdapter,
  type PlatformStorageAdapter,
} from './storage';

export type NativePlatform = 'android' | 'windows';

export interface NativeGoogleTokens {
  idToken: string;
  accessToken?: string;
}

export interface MiniPVSNativeBridge {
  platform: NativePlatform;
  secureStorage: PlatformStorageAdapter;
  auth: {
    signInWithGoogle(): Promise<NativeGoogleTokens>;
  };
}

declare global {
  interface Window {
    __MINIPVS_NATIVE__?: MiniPVSNativeBridge;
  }
}

let initialized = false;
let detectedPlatform: NativePlatform | 'web' = 'web';

/** Detects the packaged shell and installs its OS-backed storage before React/auth starts. */
export function initializeNativePlatform(): NativePlatform | 'web' {
  if (initialized) return detectedPlatform;
  initialized = true;

  if (typeof window === 'undefined') return detectedPlatform;
  const bridge = window.__MINIPVS_NATIVE__;
  if (!bridge || !['android', 'windows'].includes(bridge.platform)) return detectedPlatform;

  const storage = bridge.secureStorage;
  const auth = bridge.auth;
  if (
    !storage
    || typeof storage.getItem !== 'function'
    || typeof storage.setItem !== 'function'
    || typeof storage.removeItem !== 'function'
    || !auth
    || typeof auth.signInWithGoogle !== 'function'
  ) {
    throw new Error('Нативный мост Mini-PVS установлен некорректно.');
  }

  const adapter: PlatformStorageAdapter = {
    getItem: (key) => storage.getItem(key),
    setItem: (key, value) => storage.setItem(key, value),
    removeItem: (key) => storage.removeItem(key),
  };
  configurePlatformStorageAdapter(adapter);
  detectedPlatform = bridge.platform;
  return detectedPlatform;
}

export function getNativePlatform(): NativePlatform | 'web' {
  return detectedPlatform;
}

export async function requestNativeGoogleTokens(): Promise<NativeGoogleTokens | null> {
  if (detectedPlatform === 'web' || typeof window === 'undefined') return null;
  const result = await window.__MINIPVS_NATIVE__?.auth.signInWithGoogle();
  if (!result || typeof result.idToken !== 'string' || !result.idToken.trim()) {
    throw new Error('Нативная авторизация Google не вернула ID-токен.');
  }
  return result;
}
