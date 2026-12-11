import { signOut } from 'firebase/auth';
import { auth } from '../firebase';
import { signOutNativeAuth } from './nativeBridge';
import { clearServerAuth } from './serverAuth';

/** Clears both native Firebase state and the JavaScript Firebase session. */
export async function signOutFromPlatform(): Promise<void> {
  let nativeSignOutError: unknown;
  try {
    await signOutNativeAuth();
  } catch (error) {
    nativeSignOutError = error;
  }

  await clearServerAuth();
  await signOut(auth);
  if (nativeSignOutError) throw nativeSignOutError;
}
