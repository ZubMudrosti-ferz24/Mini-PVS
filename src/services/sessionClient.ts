import { clearOfflineUserData } from './offlineCache';
import { apiFetch } from '../platform/apiTransport';
import type { User } from 'firebase/auth';

const DEVICE_ID_KEY = 'mini_pvs_device_id_v1';
const SESSION_KEY_PREFIX = 'mini_pvs_session_v1:';

function storageGet(key: string): string {
  try { return localStorage.getItem(key) || ''; } catch { return ''; }
}
function storageSet(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { throw new Error('Не удалось сохранить данные сессии устройства.'); }
}
function storageRemove(key: string): void {
  try { localStorage.removeItem(key); } catch { /* ignore */ }
}

export function getDeviceId(): string {
  let id = storageGet(DEVICE_ID_KEY);
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(id)) {
    id = globalThis.crypto?.randomUUID?.() || `device_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    storageSet(DEVICE_ID_KEY, id);
  }
  return id;
}

function sessionKey(uid: string): string {
  return `${SESSION_KEY_PREFIX}${uid}`;
}

export function getStoredSessionId(uid: string): string {
  return storageGet(sessionKey(uid));
}

export function clearStoredSession(uid: string): void {
  storageRemove(sessionKey(uid));
}

export async function ensureDeviceSession(user: User): Promise<string> {
  const idToken = await user.getIdToken();
  const savedSessionId = getStoredSessionId(user.uid);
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
    clearStoredSession(user.uid);
  }

  const create = await apiFetch('/api/auth/session', {
    method: 'POST',
    headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId: getDeviceId() }),
    cache: 'no-store',
  });
  const payload = await create.json().catch(() => ({})) as { sessionId?: string; error?: string };
  if (!create.ok || !payload.sessionId) {
    throw new Error(payload.error || 'Не удалось создать сессию устройства.');
  }
  storageSet(sessionKey(user.uid), payload.sessionId);
  return payload.sessionId;
}

export async function authenticatedApiFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
): Promise<Response> {
  const method = (init.method || 'GET').toUpperCase();
  if (typeof navigator !== 'undefined' && !navigator.onLine && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    throw new Error('В офлайн-режиме изменения и запросы к ИИ запрещены.');
  }
  const user = (await import('../firebase')).auth.currentUser;
  if (!user) throw new Error('Требуется авторизация.');
  const idToken = await user.getIdToken();
  const sessionId = getStoredSessionId(user.uid);
  if (!sessionId) throw new Error('Сессия устройства не создана. Повторите вход.');
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${idToken}`);
  headers.set('X-MiniPVS-Session', sessionId);
  const response = await apiFetch(input, { ...init, headers });
  if (response.status === 401) {
    clearStoredSession(user.uid);
    await clearOfflineUserData(user.uid).catch(() => undefined);
    // A server-side session denial must also clear the authenticated UI state.
    const { auth: currentAuth } = await import('../firebase');
    const { signOut } = await import('firebase/auth');
    await signOut(currentAuth).catch(() => undefined);
  }
  return response;
}

export async function revokeCurrentDeviceSession(user: User): Promise<void> {
  const sessionId = getStoredSessionId(user.uid);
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
    clearStoredSession(user.uid);
  }
}

export async function revokeAllDeviceSessions(user: User): Promise<void> {
  const sessionId = getStoredSessionId(user.uid);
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
  clearStoredSession(user.uid);
}
