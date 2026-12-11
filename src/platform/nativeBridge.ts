import { Capacitor } from '@capacitor/core';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { FirebaseAuthentication } from '@capacitor-firebase/authentication';
import { SecureStorage } from '@aparajita/capacitor-secure-storage';
import { installNativeFirebaseFetch } from './nativeFirebaseFetch';
import {
  configurePlatformStorageAdapter,
  type PlatformStorageAdapter,
} from './storage';

export type NativePlatform = 'android' | 'windows';

let initialized = false;
let detectedPlatform: NativePlatform | 'web' = 'web';

export function createSecureStorageAdapter(
  storage: PlatformStorageAdapter,
): PlatformStorageAdapter {
  return {
    getItem: (key) => storage.getItem(key),
    setItem: (key, value) => storage.setItem(key, value),
    removeItem: (key) => storage.removeItem(key),
  };
}

/** Installs Android Keystore-backed device/session metadata storage before app services load. Firebase JS Auth persistence remains IndexedDB as required by the Capacitor Firebase JS SDK integration. */
export async function initializeNativePlatform(): Promise<NativePlatform | 'web'> {
  if (initialized) return detectedPlatform;
  if (isTauri()) {
    installNativeFirebaseFetch();
    configurePlatformStorageAdapter({
      getItem: (key) => invoke<string | null>('secure_store_get', { key }),
      setItem: (key, value) => invoke<void>('secure_store_set', { key, value }),
      removeItem: (key) => invoke<void>('secure_store_remove', { key }),
    });
    detectedPlatform = 'windows';
    initialized = true;
    return detectedPlatform;
  }

  if (!Capacitor.isNativePlatform()) {
    initialized = true;
    return detectedPlatform;
  }

  const platform = Capacitor.getPlatform();
  if (platform !== 'android') {
    throw new Error(`Платформа "${platform}" пока не поддерживается Mini-PVS.`);
  }

  await SecureStorage.setKeyPrefix('mini-pvs-secure_');
  configurePlatformStorageAdapter(createSecureStorageAdapter(SecureStorage));
  detectedPlatform = 'android';
  initialized = true;
  return detectedPlatform;
}

export function getNativePlatform(): NativePlatform | 'web' {
  return detectedPlatform;
}

/** Native Google sign-in; Windows prefers an access token while Android uses its ID token. */
export async function requestNativeGoogleTokens(): Promise<{ idToken?: string; accessToken?: string; oauthCode?: string; codeVerifier?: string; redirectUri?: string; clientId?: string; clientSecret?: string } | null> {
  if (detectedPlatform === 'web') return null;
  if (detectedPlatform === 'windows') {
    const clientId = import.meta.env.VITE_GOOGLE_DESKTOP_CLIENT_ID;
    if (!clientId) {
      throw new Error('Не настроен OAuth-клиент Google для Windows. Требуется VITE_GOOGLE_DESKTOP_CLIENT_ID.');
    }
    const tokens = await invoke<{
      code?: string; codeVerifier?: string; redirectUri?: string;
      clientId?: string; clientSecret?: string;
    }>('google_oauth_sign_in', { clientId });
    if (!tokens?.code || !tokens.codeVerifier || !tokens.redirectUri || !tokens.clientId || !tokens.clientSecret) {
      throw new Error('Системный браузер не вернул полный набор данных OAuth.');
    }
    return {
      oauthCode: tokens.code,
      codeVerifier: tokens.codeVerifier,
      redirectUri: tokens.redirectUri,
      clientId: tokens.clientId,
      clientSecret: tokens.clientSecret,
    };
  }
  const result = await FirebaseAuthentication.signInWithGoogle({ skipNativeAuth: true });
  const idToken = result.credential?.idToken;
  if (!idToken || !idToken.trim()) {
    throw new Error('Google Sign-In не вернул ID-токен. Проверьте Android OAuth SHA-1/SHA-256.');
  }
  return { idToken };
}

/**
 * Clears the Android Credential Manager provider state after a failed re-authentication.
 * The plugin's signOut implementation clears Credential Manager state as well as native Firebase Auth.
 * Native sign-in uses skipNativeAuth, so the JavaScript Firebase session is not affected.
 */
export async function clearNativeGoogleCredentialState(): Promise<void> {
  if (detectedPlatform !== 'android') return;
  await FirebaseAuthentication.signOut();
  // The native plugin dispatches clearCredentialState asynchronously.
  await new Promise<void>((resolve) => setTimeout(resolve, 500));
}

export async function signOutNativeAuth(): Promise<void> {
  if (detectedPlatform !== 'android') return;
  await FirebaseAuthentication.signOut();
}
