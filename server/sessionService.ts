import crypto from 'node:crypto';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import type { Auth } from 'firebase-admin/auth';
import { getAdminAuth, getAdminFirestore } from './firebaseAdmin';

export interface SessionDeviceInfo {
  deviceId: string;
  deviceName: string;
  platform: 'web' | 'android' | 'windows';
  browser: string;
}

export interface UserDeviceRecord extends SessionDeviceInfo {
  firstSeenAt: number;
  lastSeenAt: number;
  status: 'active' | 'removed';
}

export interface SessionServiceDeps {
  db?: Firestore;
  auth?: Pick<Auth, 'revokeRefreshTokens'>;
  now?: () => number;
}

function getDb(override?: Firestore): Firestore {
  const db = override || getAdminFirestore();
  if (!db) throw new Error('Firebase Admin Firestore не настроен.');
  return db;
}

export function isFreshAuthAllowedForNewDevice(
  authTimeSec: number,
  requiredAfterSec: number,
  lastFreshAuthUsedSec: number,
): boolean {
  if (!Number.isFinite(requiredAfterSec) || requiredAfterSec <= 0) return true;
  return Number.isFinite(authTimeSec)
    && authTimeSec > Math.max(requiredAfterSec, Number.isFinite(lastFreshAuthUsedSec) ? lastFreshAuthUsedSec : 0);
}

function safeId(value: unknown): string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(value) ? value : '';
}

export function detectDevice(userAgent: string, deviceId: string): SessionDeviceInfo {
  const ua = userAgent.slice(0, 1000);
  const platform: SessionDeviceInfo['platform'] =
    /Android/i.test(ua) ? 'android' : /Windows/i.test(ua) ? 'windows' : 'web';
  const browser =
    /Edg\//i.test(ua) ? 'Edge' :
    /Firefox\//i.test(ua) ? 'Firefox' :
    /Chrome\//i.test(ua) ? 'Chrome' :
    /Safari\//i.test(ua) && !/Chrome\//i.test(ua) ? 'Safari' : 'Browser';
  const os = platform === 'android' ? 'Android' : platform === 'windows' ? 'Windows' : 'Web';
  return { deviceId, deviceName: `${os} · ${browser}`, platform, browser };
}

export async function createUserSession(uid: string, userAgent: string, rawDeviceId: unknown, authTimeSec = 0, deps: SessionServiceDeps = {}) {
  const deviceId = safeId(rawDeviceId);
  if (!deviceId) throw new Error('Некорректный идентификатор устройства.');

  const db = getDb(deps.db);
  const now = (deps.now || Date.now)();
  const sessionId = crypto.randomUUID();
  const device = detectDevice(userAgent, deviceId);
  const securityRef = db.doc(`users/${uid}/private/security`);
  const deviceRef = db.doc(`users/${uid}/devices/${deviceId}`);
  const sessionRef = db.doc(`users/${uid}/sessions/${sessionId}`);

  await db.runTransaction(async (tx) => {
    const [securitySnap, deviceSnap] = await Promise.all([
      tx.get(securityRef),
      tx.get(deviceRef),
    ]);
    const security = securitySnap.data() || {};
    if (deviceSnap.exists && deviceSnap.data()?.status === 'removed') {
      throw new Error('Это устройство было удалено из списка. Выполните вход из нового профиля браузера.');
    }
    if (security.accessState === 'blocked') {
      throw new Error('Доступ к учётной записи заблокирован владельцем.');
    }
    const freshLoginAfter = Number(security.requireFreshLoginAfterSec || 0);
    const lastFreshAuthUsed = Number(security.lastFreshAuthTimeUsed || 0);
    if (!deviceSnap.exists && !isFreshAuthAllowedForNewDevice(authTimeSec, freshLoginAfter, lastFreshAuthUsed)) {
      throw new Error('После удаления устройства требуется повторный вход через Google.');
    }
    const sessionVersion = Number.isSafeInteger(security.sessionVersion)
      ? Number(security.sessionVersion)
      : 0;
    const firstSeenAt = Number(deviceSnap.data()?.firstSeenAt || now);
    tx.set(securityRef, {
      sessionVersion,
      accessState: 'active',
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    if (!deviceSnap.exists && freshLoginAfter > 0) {
      tx.set(securityRef, { lastFreshAuthTimeUsed: authTimeSec }, { merge: true });
    }
    tx.set(deviceRef, {
      ...device,
      firstSeenAt,
      lastSeenAt: now,
      status: 'active',
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    tx.create(sessionRef, {
      sessionId,
      deviceId,
      sessionVersion,
      status: 'active',
      createdAt: now,
      lastSeenAt: now,
      revokedAt: null,
    });
  });

  return { sessionId, device };
}

export const REVOKED_SESSION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export function isRevokedSessionExpired(
  status: unknown,
  revokedAt: unknown,
  now = Date.now(),
): boolean {
  return status === 'revoked'
    && typeof revokedAt === 'number'
    && Number.isFinite(revokedAt)
    && revokedAt > 0
    && revokedAt <= now - REVOKED_SESSION_RETENTION_MS;
}

export async function purgeExpiredRevokedSessions(uid: string, now = Date.now()): Promise<number> {
  const db = getDb();
  const revoked = await db.collection(`users/${uid}/sessions`)
    .where('status', '==', 'revoked')
    .get();
  const expiredDocs = revoked.docs.filter((doc) =>
    isRevokedSessionExpired(doc.data().status, doc.data().revokedAt, now),
  );
  for (let offset = 0; offset < expiredDocs.length; offset += 450) {
    const batch = db.batch();
    expiredDocs.slice(offset, offset + 450).forEach((doc) => batch.delete(doc.ref));
    await batch.commit();
  }
  return expiredDocs.length;
}

export async function listUserDevices(uid: string): Promise<UserDeviceRecord[]> {
  await purgeExpiredRevokedSessions(uid).catch(() => 0);
  const snap = await getDb().collection(`users/${uid}/devices`).where('status', '==', 'active').get();
  return snap.docs.map((item) => {
    const d = item.data();
    return {
      deviceId: item.id,
      deviceName: String(d.deviceName || 'Unknown device'),
      platform: d.platform === 'android' || d.platform === 'windows' ? d.platform : 'web',
      browser: String(d.browser || 'Browser'),
      firstSeenAt: Number(d.firstSeenAt || 0),
      lastSeenAt: Number(d.lastSeenAt || 0),
      status: 'active' as const,
    };
  }).sort((a, b) => b.lastSeenAt - a.lastSeenAt);
}

export interface SessionVerificationState {
  security?: { accessState?: unknown; sessionVersion?: unknown } | null;
  session?: { status?: unknown; sessionVersion?: unknown; deviceId?: unknown } | null;
  device?: { status?: unknown } | null;
}

/** Pure authorization decision shared by the Firestore-backed guard and its security tests. */
export function isUserSessionStateValid(state: SessionVerificationState): boolean {
  const security = state.security || {};
  const session = state.session || {};
  const device = state.device || {};
  if (security.accessState !== 'active' || session.status !== 'active') return false;
  if (Number(session.sessionVersion) !== Number(security.sessionVersion || 0)) return false;
  if (!safeId(session.deviceId) || device.status !== 'active') return false;
  return true;
}

export async function verifyUserSession(uid: string, rawSessionId: unknown, deps: SessionServiceDeps = {}): Promise<boolean> {
  if (typeof rawSessionId !== 'string' || !/^[a-f0-9-]{36}$/i.test(rawSessionId)) return false;
  const db = getDb(deps.db);
  const [securitySnap, sessionSnap] = await Promise.all([
    db.doc(`users/${uid}/private/security`).get(),
    db.doc(`users/${uid}/sessions/${rawSessionId}`).get(),
  ]);
  if (!sessionSnap.exists) return false;
  const security = securitySnap.data() || {};
  const session = sessionSnap.data() || {};
  const deviceId = safeId(session.deviceId);
  if (!deviceId) return false;
  const deviceRef = db.doc(`users/${uid}/devices/${deviceId}`);
  const deviceSnap = await deviceRef.get();
  if (!isUserSessionStateValid({
    security,
    session,
    device: deviceSnap.exists ? deviceSnap.data() : null,
  })) return false;

  // Keep the device list's activity timestamp useful without writing on every API call.
  const now = (deps.now || Date.now)();
  if (now - Number(session.lastSeenAt || 0) >= 5 * 60_000) {
    await Promise.all([
      db.doc(`users/${uid}/sessions/${rawSessionId}`).update({ lastSeenAt: now }),
      deviceRef.update({ lastSeenAt: now, updatedAt: FieldValue.serverTimestamp() }),
    ]);
  }
  return true;
}
export async function getSessionDetails(uid: string, rawSessionId: unknown) {
  if (typeof rawSessionId !== 'string' || !/^[a-f0-9-]{36}$/i.test(rawSessionId)) return null;
  const db = getDb();
  const snap = await db.doc(`users/${uid}/sessions/${rawSessionId}`).get();
  if (!snap.exists) return null;
  const data = snap.data() || {};
  return { sessionId: rawSessionId, deviceId: String(data.deviceId || ''), status: String(data.status || 'revoked') };
}
export async function revokeUserSession(uid: string, rawSessionId: unknown, deps: SessionServiceDeps = {}): Promise<void> {
  if (typeof rawSessionId !== 'string' || !/^[a-f0-9-]{36}$/i.test(rawSessionId)) {
    throw new Error('Некорректный идентификатор сессии.');
  }
  const db = getDb(deps.db);
  const sessionRef = db.doc(`users/${uid}/sessions/${rawSessionId}`);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(sessionRef);
    if (!snap.exists) return;
    tx.update(sessionRef, { status: 'revoked', revokedAt: (deps.now || Date.now)() });
  });
}

export async function removeUserDevice(uid: string, rawDeviceId: unknown, deps: SessionServiceDeps = {}): Promise<void> {
  const deviceId = safeId(rawDeviceId);
  if (!deviceId) throw new Error('Некорректный идентификатор устройства.');
  const db = getDb(deps.db);
  const deviceRef = db.doc(`users/${uid}/devices/${deviceId}`);
  const securityRef = db.doc(`users/${uid}/private/security`);
  const sessionsQuery = db.collection(`users/${uid}/sessions`)
    .where('deviceId', '==', deviceId)
    .where('status', '==', 'active');
  const now = (deps.now || Date.now)();
  await db.runTransaction(async (tx) => {
    const [deviceSnap, sessionsSnap] = await Promise.all([
      tx.get(deviceRef),
      tx.get(sessionsQuery),
    ]);
    tx.set(securityRef, {
      requireFreshLoginAfterSec: Math.floor(now / 1000),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    if (deviceSnap.exists) {
      tx.update(deviceRef, { status: 'removed', removedAt: now });
    }
    sessionsSnap.docs.forEach((session) => {
      tx.update(session.ref, { status: 'revoked', revokedAt: now });
    });
  });
}

export async function updateUserAccessState(
  uid: string,
  input: { status: 'approved' | 'rejected' | 'blocked'; chamberId: string; permissions: Record<string, boolean>; reviewedBy: string },
  deps: SessionServiceDeps = {},
): Promise<void> {
  const db = getDb(deps.db);
  const authAdmin = deps.auth || getAdminAuth();
  if (!authAdmin) throw new Error('Firebase Admin Auth не настроен.');
  const accessRef = db.doc(`accessRequests/${uid}`);
  const securityRef = db.doc(`users/${uid}/private/security`);
  const revokeAccess = input.status === 'blocked' || input.status === 'rejected';

  await db.runTransaction(async (tx) => {
    const [accessSnap, securitySnap] = await Promise.all([tx.get(accessRef), tx.get(securityRef)]);
    if (!accessSnap.exists) throw new Error('Заявка пользователя не найдена.');
    const currentVersion = Number(securitySnap.data()?.sessionVersion || 0);
    tx.update(accessRef, {
      status: input.status,
      chamberId: input.chamberId,
      permissions: input.permissions,
      reviewedBy: input.reviewedBy,
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.set(securityRef, {
      sessionVersion: revokeAccess ? currentVersion + 1 : currentVersion,
      accessState: revokeAccess ? 'blocked' : 'active',
      ...(revokeAccess ? { revokedBeforeSec: Math.floor((deps.now || Date.now)() / 1000) } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
  });

  if (revokeAccess) {
    const active = await db.collection(`users/${uid}/sessions`).where('status', '==', 'active').get();
    for (let offset = 0; offset < active.docs.length; offset += 450) {
      const batch = db.batch();
      active.docs.slice(offset, offset + 450).forEach((item) =>
        batch.update(item.ref, { status: 'revoked', revokedAt: (deps.now || Date.now)() }),
      );
      await batch.commit();
    }
    await authAdmin.revokeRefreshTokens(uid);
  }
}

export async function revokeAllUserSessions(uid: string, deps: SessionServiceDeps = {}): Promise<void> {
  const db = getDb(deps.db);
  const authAdmin = deps.auth || getAdminAuth();
  if (!authAdmin) throw new Error('Firebase Admin Auth не настроен.');
  const securityRef = db.doc(`users/${uid}/private/security`);
  const sessionsRef = db.collection(`users/${uid}/sessions`).where('status', '==', 'active');
  await db.runTransaction(async (tx) => {
    const securitySnap = await tx.get(securityRef);
    const version = Number(securitySnap.data()?.sessionVersion || 0) + 1;
    tx.set(securityRef, {
      sessionVersion: version,
      accessState: securitySnap.data()?.accessState || 'active',
      revokedBeforeSec: Math.floor((deps.now || Date.now)() / 1000),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
  });
  const activeSessions = await sessionsRef.get();
  for (let offset = 0; offset < activeSessions.docs.length; offset += 450) {
    const batch = db.batch();
    activeSessions.docs.slice(offset, offset + 450).forEach((doc) =>
      batch.update(doc.ref, { status: 'revoked', revokedAt: (deps.now || Date.now)() }),
    );
    await batch.commit();
  }
  await authAdmin.revokeRefreshTokens(uid);
}
