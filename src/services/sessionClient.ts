import { clearOfflineUserData } from './offlineCache';
import { apiFetch } from '../platform/apiTransport';
import { isNetworkOnline, setApiReachable } from '../platform/nativeLifecycle';
import { platformStorageGet, platformStorageRemove, platformStorageSet } from '../platform/storage';
import type { User } from 'firebase/auth';
import { shouldSignOutAfterSessionCreation } from '../utils/authRecovery';
import { getActiveAuthUser } from '../platform/serverAuth';

const DEVICE_ID_KEY = 'mini_pvs_device_id_v1';
const SESSION_KEY_PREFIX = 'mini_pvs_session_v1:';

async function storageGet(key: string): Promise<string> {
  return (await platformStorageGet(key)) || '';
}
async function storageSet(key: string, value: string): Promise<void> {
  await platformStorageSet(key, value);
}
async function storageRemove(key: string): Promise<void> {
  await platformStorageRemove(key);
}

function createDeviceId(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  if (!globalThis.crypto?.getRandomValues) {
    throw new Error('Безопасный генератор идентификаторов устройства недоступен.');
  }
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return `device_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

export async function getDeviceId(): Promise<string> {
  let id = await storageGet(DEVICE_ID_KEY);
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(id)) {
    id = createDeviceId();
    await storageSet(DEVICE_ID_KEY, id);
  }
  return id;
}

function sessionKey(uid: string): string {
  return `${SESSION_KEY_PREFIX}${uid}`;
}

export async function getStoredSessionId(uid: string): Promise<string> {
  return storageGet(sessionKey(uid));
}

export async function saveStoredSessionId(uid: string, sessionId: string): Promise<void> {
  await storageSet(sessionKey(uid), sessionId);
}

export async function clearStoredSession(uid: string): Promise<void> {
  await storageRemove(sessionKey(uid));
}

export async function ensureDeviceSession(user: User): Promise<string> {
  const idToken = await user.getIdToken();
  const savedSessionId = await getStoredSessionId(user.uid);
  if (savedSessionId) {
    const check = await apiFetch('/api/auth/session', {
      headers: {
        Authorization: `Bearer ${idToken}`,
        'X-MiniPVS-Session': savedSessionId,
      },
      cache: 'no-store',
    });
    if (check.ok) return savedSessionId;
    if (check.status !== 401) {
      const payload = await check.json().catch(() => ({})) as { error?: string };
      throw new Error(payload.error || 'Не удалось проверить сессию устройства.');
    }
    await clearStoredSession(user.uid);
  }

  const create = await apiFetch('/api/auth/session', {
    method: 'POST',
    headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId: await getDeviceId() }),
    cache: 'no-store',
  });
  const payload = await create.json().catch(() => ({})) as { sessionId?: string; error?: string };
  if (!create.ok || !payload.sessionId) {
    if (shouldSignOutAfterSessionCreation(create.status)) {
      // The Firebase credential itself was rejected after bootstrap. Do not
      // leave the UI authenticated with no usable server session.
      await clearStoredSession(user.uid).catch(() => undefined);
      await clearOfflineUserData(user.uid).catch(() => undefined);
      const { signOutFromPlatform } = await import('../platform/platformAuth');
      await signOutFromPlatform().catch(() => undefined);
    }
    throw new Error(payload.error || 'Не удалось создать сессию устройства.');
  }
  await storageSet(sessionKey(user.uid), payload.sessionId);
  return payload.sessionId;
}

export async function authenticatedApiFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
): Promise<Response> {
  const method = (init.method || 'GET').toUpperCase();
  if (!isNetworkOnline() && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    throw new Error('В офлайн-режиме изменения и запросы к ИИ запрещены.');
  }
  const firebaseUser = (await import('../firebase')).auth.currentUser;
  const user = getActiveAuthUser(firebaseUser);
  if (!user) throw new Error('Требуется авторизация.');
  const idToken = await user.getIdToken();
  const sessionId = await getStoredSessionId(user.uid);
  if (!sessionId) throw new Error('Сессия устройства не создана. Повторите вход.');
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${idToken}`);
  headers.set('X-MiniPVS-Session', sessionId);
  let response: Response;
  try {
    response = await apiFetch(input, { ...init, headers });
    setApiReachable(response.status < 500);
  } catch (error) {
    setApiReachable(false);
    throw error;
  }
  if (response.status === 401) {
    await clearStoredSession(user.uid).catch(() => undefined);
    await clearOfflineUserData(user.uid).catch(() => undefined);
    // A server-side session denial must also clear the authenticated UI state.
    const { signOutFromPlatform } = await import('../platform/platformAuth');
    await signOutFromPlatform().catch(() => undefined);
  }
  return response;
}

export async function revokeCurrentDeviceSession(user: User): Promise<void> {
  const sessionId = await getStoredSessionId(user.uid);
  if (!sessionId) return;
  const idToken = await user.getIdToken();
  try {
    await apiFetch('/api/auth/logout', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'X-MiniPVS-Session': sessionId,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
      cache: 'no-store',
    });
  } finally {
    await clearStoredSession(user.uid);
  }
}

export async function revokeAllDeviceSessions(user: User): Promise<void> {
  const sessionId = await getStoredSessionId(user.uid);
  if (!sessionId) throw new Error('Сессия устройства не найдена.');
  const idToken = await user.getIdToken();
  const response = await apiFetch('/api/auth/logout-all', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'X-MiniPVS-Session': sessionId,
    },
    cache: 'no-store',
  });
  const payload = await response.json().catch(() => ({})) as { error?: string };
  if (!response.ok) throw new Error(payload.error || 'Не удалось завершить все сессии.');
  await clearStoredSession(user.uid);
}
