import {
  GoogleAuthProvider,
  signInWithCredential,
  signInWithPopup,
} from 'firebase/auth';
import { auth, authPersistenceReady, googleProvider } from '../firebase';
import { getNativePlatform } from './nativeBridge';
import { saveServerAuth } from './serverAuth';
import { apiFetch } from './apiTransport';
import { getDeviceId, saveStoredSessionId } from '../services/sessionClient';
import {
  clearNativeGoogleCredentialState,
  requestNativeGoogleTokens,
} from './nativeBridge';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

async function requestNativeGoogleTokensWithRecovery(): Promise<{ idToken?: string; accessToken?: string; oauthCode?: string; codeVerifier?: string; redirectUri?: string; clientId?: string; clientSecret?: string } | null> {
  try {
    return await requestNativeGoogleTokens();
  } catch (error) {
    const message = getErrorMessage(error);
    if (!/account reauth failed|\[16\]/i.test(message)) throw error;

    // Credential Manager can retain a stale provider session after an earlier failed
    // OAuth configuration attempt. Clear that state and retry the interactive flow once.
    await clearNativeGoogleCredentialState();

    try {
      return await requestNativeGoogleTokens();
    } catch (retryError) {
      const retryMessage = getErrorMessage(retryError);
      throw new Error(
        'Google не завершил повторную проверку аккаунта даже после очистки Credential Manager. ' +
        'Проверьте, что Google включён в Firebase Authentication и что Android OAuth-клиент ' +
        'зарегистрирован для com.minipvs.portal с SHA-1 сертификата установленного APK. ' +
        `Подробности: ${retryMessage}`,
      );
    }
  }
}

/** Uses native Google Sign-In on Android, system-browser OAuth on Windows, and Firebase popup on Web. */
export async function signInWithGoogle(): Promise<void> {
  await authPersistenceReady;
  const nativeTokens = await requestNativeGoogleTokensWithRecovery();
  if (nativeTokens && getNativePlatform() === 'windows') {
    if (!nativeTokens.oauthCode || !nativeTokens.codeVerifier || !nativeTokens.redirectUri || !nativeTokens.clientId || !nativeTokens.clientSecret) throw new Error('Google не вернул данные OAuth для серверной авторизации.');
    const response = await apiFetch('/api/auth/windows-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({\n        code: nativeTokens.oauthCode,\n        codeVerifier: nativeTokens.codeVerifier,\n        redirectUri: nativeTokens.redirectUri,\n        clientId: nativeTokens.clientId,\n        clientSecret: nativeTokens.clientSecret,\n        deviceId: await getDeviceId(),\n      }),
      cache: 'no-store',
    });
    const payload = await response.json().catch(() => ({})) as {
      token?: string; expiresAtMs?: number; sessionId?: string;
      user?: { uid?: string; email?: string; displayName?: string }; error?: string;
    };
    if (!response.ok || !payload.token || !payload.sessionId || !payload.user?.uid || !payload.user.email) {
      throw new Error(payload.error || 'Сервер не смог создать сессию Mini-PVS.');
    }
    await saveStoredSessionId(payload.user.uid, payload.sessionId);
    await saveServerAuth({
      token: payload.token,
      expiresAtMs: Number(payload.expiresAtMs || 0),
      uid: payload.user.uid,
      email: payload.user.email,
      displayName: payload.user.displayName || payload.user.email.split('@')[0],
    });
    return;
  }
  if (nativeTokens) {
    const credential = nativeTokens.accessToken
      ? GoogleAuthProvider.credential(null, nativeTokens.accessToken)
      : nativeTokens.idToken
        ? GoogleAuthProvider.credential(nativeTokens.idToken)
        : null;
    if (!credential) {
      throw new Error('Google не вернул токен, необходимый для входа в Firebase.');
    }
    const result = await signInWithCredential(auth, credential);
    if (!result.user || !auth.currentUser || auth.currentUser.uid !== result.user.uid) {
      throw new Error('Google авторизовал аккаунт, но Firebase не сохранил активную сессию. Повторите вход.');
    }
    await result.user.getIdToken();
    return;
  }
  await signInWithPopup(auth, googleProvider);
}
