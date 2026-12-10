import {
  GoogleAuthProvider,
  signInWithCredential,
  signInWithPopup,
} from 'firebase/auth';
import { auth, authPersistenceReady, googleProvider } from '../firebase';
import { requestNativeGoogleTokens } from './nativeBridge';

/** Uses OS-native Google sign-in in packaged clients and the existing popup on web. */
export async function signInWithGoogle(): Promise<void> {
  await authPersistenceReady;
  const nativeTokens = await requestNativeGoogleTokens();
  if (nativeTokens) {
    const credential = GoogleAuthProvider.credential(
      nativeTokens.idToken,
      nativeTokens.accessToken,
    );
    await signInWithCredential(auth, credential);
    return;
  }
  await signInWithPopup(auth, googleProvider);
}
