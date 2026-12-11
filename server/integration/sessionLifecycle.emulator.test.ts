import test from 'node:test';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import {
  createUserSession,
  verifyUserSession,
  revokeUserSession,
  removeUserDevice,
  updateUserAccessState,
  revokeAllUserSessions,
} from '../sessionService';

const projectId = 'demo-mini-pvs';
const databaseId = 'ai-studio-ac9d02f9-e36b-4bd6-a5fc-586c5dfdb81b';
const app = initializeApp({ projectId }, 'session-lifecycle-emulator');
const db = getFirestore(app, databaseId);
const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
db.settings({ host: emulatorHost, ssl: false });

const authCalls: string[] = [];
const auth = {
  revokeRefreshTokens: async (uid: string) => { authCalls.push(uid); },
};
const deps = { db, auth, now: () => 1_800_000_000_000 };

function uniqueUid(label: string): string {
  return `lifecycle_${label}_${randomUUID().replace(/-/g, '')}`;
}

async function makeSession(uid: string, deviceId = 'device_test_0001') {
  return createUserSession(uid, 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0', deviceId, 0, deps);
}

test('session lifecycle uses real Firestore transactions in the emulator', async (t) => {
  await t.test('creates a session and revokes it individually', async () => {
    const uid = uniqueUid('revoke');
    const { sessionId } = await makeSession(uid);
    assert.equal(await verifyUserSession(uid, sessionId, deps), true);

    await revokeUserSession(uid, sessionId, deps);

    assert.equal(await verifyUserSession(uid, sessionId, deps), false);
    const stored = await db.doc(`users/${uid}/sessions/${sessionId}`).get();
    assert.equal(stored.data()?.status, 'revoked');
    assert.equal(stored.data()?.revokedAt, deps.now());
  });

  await t.test('removing a device revokes all of its sessions and requires fresh authentication', async () => {
    const uid = uniqueUid('device');
    const first = await makeSession(uid);
    const second = await makeSession(uid);
    assert.equal(await verifyUserSession(uid, first.sessionId, deps), true);
    assert.equal(await verifyUserSession(uid, second.sessionId, deps), true);

    await removeUserDevice(uid, 'device_test_0001', deps);

    assert.equal(await verifyUserSession(uid, first.sessionId, deps), false);
    assert.equal(await verifyUserSession(uid, second.sessionId, deps), false);
    assert.equal((await db.doc(`users/${uid}/devices/device_test_0001`).get()).data()?.status, 'removed');
    assert.equal((await db.doc(`users/${uid}/private/security`).get()).data()?.requireFreshLoginAfterSec, Math.floor(deps.now() / 1000));
    await assert.rejects(() => makeSession(uid), /устройство было удалено/i);
  });

  await t.test('blocking an account increments the security version and invalidates every session', async () => {
    const uid = uniqueUid('block');
    const { sessionId } = await makeSession(uid);
    await db.doc(`accessRequests/${uid}`).set({ status: 'approved', chamberId: 'test', permissions: {} });

    await updateUserAccessState(uid, {
      status: 'blocked',
      chamberId: 'test',
      permissions: {},
      reviewedBy: 'emulator-test',
    }, deps);

    assert.equal(await verifyUserSession(uid, sessionId, deps), false);
    assert.equal((await db.doc(`users/${uid}/private/security`).get()).data()?.accessState, 'blocked');
    assert.equal((await db.doc(`users/${uid}/private/security`).get()).data()?.sessionVersion, 1);
    assert.equal((await db.doc(`users/${uid}/sessions/${sessionId}`).get()).data()?.status, 'revoked');

    // The security version/state must deny the old session even before cleanup finishes.
    await db.doc(`users/${uid}/sessions/${sessionId}`).update({ status: 'active' });
    assert.equal(await verifyUserSession(uid, sessionId, deps), false);
    assert.ok(authCalls.includes(uid));
  });

  await t.test('re-approving a rejected account permits a fresh session but never revives the revoked session', async () => {
    const uid = uniqueUid('reapprove');
    await db.doc(`accessRequests/${uid}`).set({ status: 'approved', chamberId: 'test', permissions: {} });
    const oldSession = await makeSession(uid);
    assert.equal(await verifyUserSession(uid, oldSession.sessionId, deps), true);

    await updateUserAccessState(uid, {
      status: 'rejected',
      chamberId: 'test',
      permissions: {},
      reviewedBy: 'emulator-test',
    }, deps);

    assert.equal(await verifyUserSession(uid, oldSession.sessionId, deps), false);
    assert.equal((await db.doc(`users/${uid}/private/security`).get()).data()?.accessState, 'blocked');

    await updateUserAccessState(uid, {
      status: 'approved',
      chamberId: 'test',
      permissions: {},
      reviewedBy: 'emulator-test',
    }, deps);

    const security = (await db.doc(`users/${uid}/private/security`).get()).data();
    assert.equal(security?.accessState, 'active');
    assert.equal(security?.sessionVersion, 1);
    assert.equal(await verifyUserSession(uid, oldSession.sessionId, deps), false);

    const freshSession = await makeSession(uid);
    assert.notEqual(freshSession.sessionId, oldSession.sessionId);
    assert.equal(await verifyUserSession(uid, freshSession.sessionId, deps), true);
  });

  await t.test('global logout increments the session version and invalidates sessions on multiple devices', async () => {
    const uid = uniqueUid('global');
    const first = await makeSession(uid, 'device_test_0001');
    const second = await makeSession(uid, 'device_test_0002');

    await revokeAllUserSessions(uid, deps);

    assert.equal(await verifyUserSession(uid, first.sessionId, deps), false);
    assert.equal(await verifyUserSession(uid, second.sessionId, deps), false);
    assert.equal((await db.doc(`users/${uid}/private/security`).get()).data()?.sessionVersion, 1);

    // Version bump alone must reject the previous sessions even if batch cleanup is delayed.
    await db.doc(`users/${uid}/sessions/${first.sessionId}`).update({ status: 'active' });
    await db.doc(`users/${uid}/sessions/${second.sessionId}`).update({ status: 'active' });
    assert.equal(await verifyUserSession(uid, first.sessionId, deps), false);
    assert.equal(await verifyUserSession(uid, second.sessionId, deps), false);
    assert.ok(authCalls.includes(uid));
  });
});

test('test app cleanup', async () => {
  await deleteApp(app);
});
