import type { User } from 'firebase/auth';
import { platformStorageGet, platformStorageRemove, platformStorageSet } from './storage';

const STORAGE_KEY = 'mini_pvs_server_auth_v1';

interface StoredServerAuth {
  token: string;
  expiresAtMs: number;
  uid: string;
  email: string;
  displayName: string;
}

let currentServerUser: User | null = null;
const listeners = new Set<(user: User | null) => void>();

function createUser(session: StoredServerAuth): User {
  return {
    uid: session.uid,
    email: session.email,
    displayName: session.displayName,
    getIdToken: async () => session.token,
  } as User;
}

function publish(user: User | null): void {
  currentServerUser = user;
  listeners.forEach((listener) => listener(user));
}

export function subscribeServerAuth(listener: (user: User | null) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export async function restoreServerAuth(): Promise<User | null> {
  const raw = await platformStorageGet(STORAGE_KEY);
  if (!raw) {
    publish(null);
    return null;
  }
  try {
    const stored = JSON.parse(raw) as StoredServerAuth;
    if (
      typeof stored.token !== 'string' || !stored.token.startsWith('mpvs_')
      || typeof stored.uid !== 'string' || !stored.uid
      || typeof stored.email !== 'string' || !stored.email
      || !Number.isFinite(stored.expiresAtMs) || stored.expiresAtMs <= Date.now()
    ) {
      throw new Error('Invalid stored server session');
    }
    const user = createUser(stored);
    publish(user);
    return user;
  } catch {
    await platformStorageRemove(STORAGE_KEY);
    publish(null);
    return null;
  }
}

export async function saveServerAuth(session: StoredServerAuth): Promise<User> {
  await platformStorageSet(STORAGE_KEY, JSON.stringify(session));
  const user = createUser(session);
  publish(user);
  return user;
}

export async function clearServerAuth(): Promise<void> {
  await platformStorageRemove(STORAGE_KEY);
  publish(null);
}

export function getServerAuthUser(): User | null {
  return currentServerUser;
}

export function getActiveAuthUser(firebaseUser: User | null): User | null {
  return currentServerUser || firebaseUser;
}
