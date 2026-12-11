import crypto from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { getAdminFirestore } from './firebaseAdmin';

const SERVER_AUTH_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const TOKEN_PREFIX = 'mpvs_';

function getDb() {
  const db = getAdminFirestore();
  if (!db) throw new Error('Firebase Admin Firestore не настроен.');
  return db;
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export interface ServerAuthIdentity {
  uid: string;
  email: string;
  authTime: number;
}

export async function createServerAuthSession(
  uid: string,
  email: string,
  authTime = Math.floor(Date.now() / 1000),
): Promise<{ token: string; expiresAtMs: number }> {
  if (!uid || !email) throw new Error('Не удалось определить учётную запись.');
  const token = TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
  const expiresAtMs = Date.now() + SERVER_AUTH_SESSION_TTL_MS;
  await getDb().doc(`serverAuthSessions/${hashToken(token)}`).create({
    uid,
    email: email.toLowerCase(),
    authTime,
    status: 'active',
    createdAt: FieldValue.serverTimestamp(),
    expiresAtMs,
  });
  return { token, expiresAtMs };
}

export async function verifyServerAuthSession(token: string): Promise<ServerAuthIdentity | null> {
  if (!token.startsWith(TOKEN_PREFIX) || token.length > 256) return null;
  const snapshot = await getDb().doc(`serverAuthSessions/${hashToken(token)}`).get();
  if (!snapshot.exists) return null;
  const data = snapshot.data() || {};
  if (data.status !== 'active' || Number(data.expiresAtMs) <= Date.now()) return null;
  if (typeof data.uid !== 'string' || typeof data.email !== 'string') return null;
  return {
    uid: data.uid,
    email: data.email,
    authTime: Number(data.authTime) || 0,
  };
}

export async function revokeServerAuthSession(token: string): Promise<void> {
  if (!token.startsWith(TOKEN_PREFIX) || token.length > 256) return;
  const ref = getDb().doc(`serverAuthSessions/${hashToken(token)}`);
  const snapshot = await ref.get();
  if (snapshot.exists) await ref.update({ status: 'revoked', revokedAt: Date.now() });
}

export async function revokeAllServerAuthSessions(uid: string): Promise<void> {
  const db = getDb();
  const snapshot = await db.collection('serverAuthSessions')
    .where('uid', '==', uid)
    .where('status', '==', 'active')
    .get();
  for (let offset = 0; offset < snapshot.docs.length; offset += 450) {
    const batch = db.batch();
    snapshot.docs.slice(offset, offset + 450).forEach((doc) =>
      batch.update(doc.ref, { status: 'revoked', revokedAt: Date.now() }),
    );
    await batch.commit();
  }
}
