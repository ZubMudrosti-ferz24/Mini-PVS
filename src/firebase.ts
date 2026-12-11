import { Capacitor } from '@capacitor/core';
import { isTauri } from '@tauri-apps/api/core';
import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  indexedDBLocalPersistence,
  initializeAuth,
  setPersistence,
  browserLocalPersistence,
} from 'firebase/auth';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
const isNative = Capacitor.isNativePlatform();
const isDesktop = isTauri();

// Capacitor WebViews need IndexedDB persistence; ordinary browsers keep local persistence.
export const auth = isNative || isDesktop
  ? initializeAuth(app, { persistence: indexedDBLocalPersistence })
  : getAuth(app);

export const authPersistenceReady = isNative || isDesktop
  ? Promise.resolve()
  : setPersistence(auth, browserLocalPersistence);

export const googleProvider = new GoogleAuthProvider();
