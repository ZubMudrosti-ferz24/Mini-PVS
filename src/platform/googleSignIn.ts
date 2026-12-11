import {
  GoogleAuthProvider,
  signInWithCredential,
  signInWithPopup,
} from 'firebase/auth';
import { auth, authPersistenceReady, googleProvider } from '../firebase';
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

async function requestNativeGoogleTokensWithRecovery(): Promise<{ idToken?: string; accessToken?: string } | null> {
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
