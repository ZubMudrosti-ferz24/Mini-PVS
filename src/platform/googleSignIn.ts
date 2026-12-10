import {
  GoogleAuthProvider,
  signInWithCredential,
  signInWithPopup,
} from 'firebase/auth';
import { auth, authPersistenceReady, googleProvider } from '../firebase';
import { requestNativeGoogleTokens } from './nativeBridge';

/** Uses native Google Sign-In on Android and the existing Firebase popup on Web. */
export async function signInWithGoogle(): Promise<void> {
  await authPersistenceReady;
  const nativeTokens = await requestNativeGoogleTokens();
  if (nativeTokens) {
    const credential = GoogleAuthProvider.credential(nativeTokens.idToken);
    await signInWithCredential(auth, credential);
    return;
  }
  await signInWithPopup(auth, googleProvider);
}
