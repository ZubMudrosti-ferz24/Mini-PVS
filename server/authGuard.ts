import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isPrimaryOwnerEmail } from '../src/utils/permissions';
import { getAdminAuth, getAdminFirestore } from './firebaseAdmin';
import { verifyUserSession } from './sessionService';

export interface FirebaseClientConfig {
  projectId: string;
  apiKey: string;
  firestoreDatabaseId: string;
}

export interface AccessVerificationResult {
  ok: true;
  uid: string;
  email: string;
  idToken: string;
  authTime: number;
  chamberId: string;
  isPrimaryOwner: boolean;
  isFullOwner: boolean;
  canReadLaws: boolean;
}

export interface AccessVerificationFailure {
  ok: false;
  status: number;
  error: string;
}

export type VerifyAccessOutcome = AccessVerificationResult | AccessVerificationFailure;

// Authorization state is read from Firestore on every protected request.
// Identity caching is disabled too, so token revocation is not hidden by a positive cache.
export const AUTH_GUARD_CACHE_TTL_MS = 0;

interface CachedTokenIdentity {
  uid: string;
  email: string;
  authTime: number;
  expiresAtMs: number;
}

interface CachedUidAccess {
  ok: boolean;
  status?: number;
  error?: string;
  chamberId: string;
  isPrimaryOwner: boolean;
  isFullOwner: boolean;
  canAnalyze: boolean;
  canReadLaws: boolean;
  expiresAtMs: number;
}

const tokenIdentityCache = new Map<string, CachedTokenIdentity>();
const uidAccessCache = new Map<string, CachedUidAccess>();

let cachedConfig: FirebaseClientConfig | null = null;

function getFirebaseConfig(): FirebaseClientConfig {
  if (cachedConfig) return cachedConfig;
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  const raw = fs.readFileSync(configPath, 'utf8');
  cachedConfig = JSON.parse(raw) as FirebaseClientConfig;
  return cachedConfig;
}

function hashIdToken(idToken: string): string {
  return crypto.createHash('sha256').update(idToken).digest('hex');
}

function readJwtExpMs(idToken: string): number | null {
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(
      Buffer.from(parts[1], 'base64url').toString('utf8'),
    ) as { exp?: number };
    if (typeof payload.exp === 'number' && Number.isFinite(payload.exp)) {
      return payload.exp * 1000;
    }
  } catch {
    return null;
  }
  return null;
}

export function clearAuthGuardCache(uid?: string): void {
  if (uid) {
    uidAccessCache.delete(uid);
    for (const [tokenHash, entry] of tokenIdentityCache.entries()) {
      if (entry.uid === uid) {
        tokenIdentityCache.delete(tokenHash);
      }
    }
  } else {
    tokenIdentityCache.clear();
    uidAccessCache.clear();
  }
}

export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader || typeof authHeader !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match?.[1]?.trim() || null;
}

interface FirestoreRestValue {
  stringValue?: string;
  booleanValue?: boolean;
  mapValue?: {
    fields?: Record<string, FirestoreRestValue>;
  };
}

export function evaluateFirestoreAccessDocument(docPayload: unknown): {
  approved: boolean;
  canAnalyze: boolean;
  canReadLaws: boolean;
  isFullOwner: boolean;
  chamberId: string;
  status: string;
} {
  if (!docPayload || typeof docPayload !== 'object') {
    return {
      approved: false,
      canAnalyze: false,
      canReadLaws: false,
      isFullOwner: false,
      chamberId: '',
      status: 'missing',
    };
  }
  const fields = (docPayload as { fields?: Record<string, FirestoreRestValue> }).fields;
  if (!fields) {
    return {
      approved: false,
      canAnalyze: false,
      canReadLaws: false,
      isFullOwner: false,
      chamberId: '',
      status: 'missing',
    };
  }

  const status = fields.status?.stringValue || 'pending';
  const chamberId = fields.chamberId?.stringValue || '';
  const permFields = fields.permissions?.mapValue?.fields || {};
  const fullOwner = Boolean(permFields.fullOwner?.booleanValue);
  const analyze = Boolean(permFields.analyze?.booleanValue);
  const canViewLaws = Boolean(permFields.viewLaws?.booleanValue);
  const canEditLaws = Boolean(permFields.editLaws?.booleanValue);
  const approved = status === 'approved';
  const canAnalyze = approved && (fullOwner || analyze);
  const canReadLaws = approved && (fullOwner || analyze || canViewLaws || canEditLaws);

  return { approved, canAnalyze, canReadLaws, isFullOwner: approved && fullOwner, chamberId, status };
}

export function evaluateChamberLlmSettingsDocument(docPayload: unknown): boolean {
  if (!docPayload || typeof docPayload !== 'object') return false;
  const fields = (docPayload as { fields?: Record<string, FirestoreRestValue> }).fields;
  if (!fields) return false;
  return Boolean(fields.allowExternalAi?.booleanValue);
}

async function fetchFirestoreDocument(
  idToken: string,
  documentPath: string,
  config: FirebaseClientConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; status: number; payload?: unknown }> {
  const dbId = config.firestoreDatabaseId || '(default)';
  const encodedPath = documentPath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  const fsUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    config.projectId,
  )}/databases/${encodeURIComponent(dbId)}/documents/${encodedPath}`;

  const fsRes = await fetchImpl(fsUrl, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  });

  if (!fsRes.ok) {
    return { ok: false, status: fsRes.status };
  }

  return { ok: true, status: fsRes.status, payload: await fsRes.json() };
}

export async function fetchChamberAllowExternalAi(
  idToken: string,
  chamberId: string,
): Promise<boolean> {
  if (!chamberId || !/^[a-zA-Z0-9_-]{1,128}$/.test(chamberId)) {
    return false;
  }
  try {
    // Prefer the Admin SDK (bypasses rules); access was already verified by the caller.
    const adminDb = getAdminFirestore();
    if (adminDb) {
      try {
        const snap = await adminDb.doc(`chambers/${chamberId}/settings/llm`).get();
        return snap.exists ? Boolean(snap.data()?.allowExternalAi) : false;
      } catch (err) {
        console.error(
          'Admin read of settings/llm failed, falling back to user token:',
          err instanceof Error ? err.message : String(err),
        );
      }
    }
    const res = await fetchFirestoreDocument(
      idToken,
      `chambers/${chamberId}/settings/llm`,
      getFirebaseConfig(),
    );
    if (!res.ok) return false;
    return evaluateChamberLlmSettingsDocument(res.payload);
  } catch {
    return false;
  }
}

export interface VerifyAnalyzeAccessDeps {
  fetchImpl?: typeof fetch;
  now?: () => number;
  config?: FirebaseClientConfig;
  cacheTtlMs?: number;
}

async function verifyAnalyzeAccessIdentity(
  authHeader: string | undefined,
  options: { requireAnalyzePermission?: boolean } = {},
  deps: VerifyAnalyzeAccessDeps = {},
): Promise<VerifyAccessOutcome> {
  const requireAnalyze = options.requireAnalyzePermission ?? true;
  const idToken = extractBearerToken(authHeader);
  if (!idToken) {
    return { ok: false, status: 401, error: 'Требуется авторизация.' };
  }

  const fetchImpl = deps.fetchImpl || fetch;
  const nowMs = (deps.now || Date.now)();
  const cacheTtlMs = deps.cacheTtlMs ?? AUTH_GUARD_CACHE_TTL_MS;

  let config: FirebaseClientConfig;
  try {
    config = deps.config || getFirebaseConfig();
  } catch {
    return { ok: false, status: 500, error: 'Ошибка конфигурации авторизации.' };
  }

  try {
    const tokenHash = hashIdToken(idToken);
    let uid = '';
    let email = '';
    let authTime = 0;

    const cachedIdentity = tokenIdentityCache.get(tokenHash);
    if (cachedIdentity && cachedIdentity.expiresAtMs > nowMs) {
      uid = cachedIdentity.uid;
      email = cachedIdentity.email;
      authTime = cachedIdentity.authTime;
    } else {
      const adminAuth = getAdminAuth();
      if (adminAuth) {
        try {
          const decoded = await adminAuth.verifyIdToken(idToken, true);
          if (!decoded.uid || typeof decoded.email !== 'string') {
            return { ok: false, status: 401, error: 'Учётная запись не найдена.' };
          }
          if (decoded.email_verified !== true) {
            return { ok: false, status: 403, error: 'Доступ не подтверждён.' };
          }
          uid = decoded.uid;
          email = decoded.email;
          authTime = Number(decoded.auth_time || 0);
        } catch {
          return { ok: false, status: 401, error: 'Сессия авторизации недействительна или отозвана.' };
        }
      } else {
        // Compatibility fallback for deployments without Firebase Admin credentials.
        const lookupRes = await fetchImpl(
          `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(config.apiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ idToken }),
          },
        );

        if (!lookupRes.ok) {
          return { ok: false, status: 401, error: 'Сессия авторизации недействительна.' };
        }

        const lookupData = (await lookupRes.json()) as {
          users?: Array<{
            localId?: string;
            email?: string;
            emailVerified?: boolean;
            disabled?: boolean;
          }>;
        };

        const user = lookupData.users?.[0];
        if (!user?.localId || !user?.email) {
          return { ok: false, status: 401, error: 'Учётная запись не найдена.' };
        }

        if (user.disabled === true) {
          return { ok: false, status: 403, error: 'Учётная запись отключена.' };
        }

        if (!user.emailVerified) {
          return { ok: false, status: 403, error: 'Доступ не подтверждён.' };
        }

        uid = user.localId;
        email = user.email;
      }

      const jwtExpMs = readJwtExpMs(idToken);
      const tokenCacheExpiry = jwtExpMs
        ? Math.min(nowMs + cacheTtlMs, Math.max(nowMs, jwtExpMs - 5000))
        : nowMs + cacheTtlMs;

      if (tokenCacheExpiry > nowMs) {
        tokenIdentityCache.set(tokenHash, {
          uid,
          email,
          authTime,
          expiresAtMs: tokenCacheExpiry,
        });
      }
    }

    const cachedAccess = uidAccessCache.get(uid);
    if (cachedAccess && cachedAccess.expiresAtMs > nowMs) {
      if (!cachedAccess.ok) {
        return {
          ok: false,
          status: cachedAccess.status || 403,
          error: cachedAccess.error || 'Доступ ожидает подтверждения.',
        };
      }
      if (requireAnalyze && !cachedAccess.canAnalyze) {
        return { ok: false, status: 403, error: 'Недостаточно прав для выполнения операции.' };
      }
      return {
        ok: true,
        uid,
        email,
        idToken,
        authTime,
        chamberId: cachedAccess.chamberId,
        isPrimaryOwner: cachedAccess.isPrimaryOwner,
        isFullOwner: cachedAccess.isFullOwner,
        canReadLaws: cachedAccess.canReadLaws,
      };
    }

    if (isPrimaryOwnerEmail(email)) {
      let ownerChamberId = '';
      try {
        const ownerAccess = await fetchFirestoreDocument(
          idToken,
          `accessRequests/${uid}`,
          config,
          fetchImpl,
        );
        if (ownerAccess.ok) {
          ownerChamberId = evaluateFirestoreAccessDocument(ownerAccess.payload).chamberId;
        }
      } catch {
        // Optional lookup; primary owner remains authorized
      }

      uidAccessCache.set(uid, {
        ok: true,
        chamberId: ownerChamberId,
        isPrimaryOwner: true,
        isFullOwner: true,
        canAnalyze: true,
        canReadLaws: true,
        expiresAtMs: nowMs + cacheTtlMs,
      });

      return {
        ok: true,
        uid,
        email,
        idToken,
        authTime,
        chamberId: ownerChamberId,
        isPrimaryOwner: true,
        isFullOwner: true,
        canReadLaws: true,
      };
    }

    const fsDoc = await fetchFirestoreDocument(
      idToken,
      `accessRequests/${uid}`,
      config,
      fetchImpl,
    );
    if (!fsDoc.ok) {
      uidAccessCache.set(uid, {
        ok: false,
        status: 403,
        error: 'Доступ ожидает подтверждения.',
        chamberId: '',
        isPrimaryOwner: false,
        isFullOwner: false,
        canAnalyze: false,
        canReadLaws: false,
        expiresAtMs: nowMs + cacheTtlMs,
      });
      return { ok: false, status: 403, error: 'Доступ ожидает подтверждения.' };
    }

    const evaluation = evaluateFirestoreAccessDocument(fsDoc.payload);

    if (!evaluation.approved) {
      const accessError = evaluation.status === 'blocked'
        ? 'Доступ к учётной записи заблокирован владельцем.'
        : evaluation.status === 'rejected'
        ? 'В доступе отказано владельцем.'
        : 'Доступ ожидает подтверждения.';
      return { ok: false, status: 403, error: accessError };
    }

    uidAccessCache.set(uid, {
      ok: true,
      chamberId: evaluation.chamberId,
      isPrimaryOwner: false,
      isFullOwner: evaluation.isFullOwner,
      canAnalyze: evaluation.canAnalyze,
      canReadLaws: evaluation.canReadLaws,
      expiresAtMs: nowMs + cacheTtlMs,
    });

    if (requireAnalyze && !evaluation.canAnalyze) {
      return { ok: false, status: 403, error: 'Недостаточно прав для выполнения операции.' };
    }

    return {
      ok: true,
      uid,
      email,
      idToken,
      authTime,
      chamberId: evaluation.chamberId,
      isPrimaryOwner: false,
      isFullOwner: evaluation.isFullOwner,
      canReadLaws: evaluation.canReadLaws,
    };
  } catch {
    return { ok: false, status: 500, error: 'Не удалось проверить права доступа.' };
  }
}

export async function verifyAnalyzeAccess(
  authHeader: string | undefined,
  options: { requireAnalyzePermission?: boolean; requireSession?: boolean; sessionId?: unknown } = {},
  deps: VerifyAnalyzeAccessDeps = {},
): Promise<VerifyAccessOutcome> {
  const access = await verifyAnalyzeAccessIdentity(authHeader, options, deps);
  if (!access.ok) return access;
  if (options.requireSession === false) return access;
  const sessionValid = await verifyUserSession(access.uid, options.sessionId).catch(() => false);
  if (!sessionValid) {
    return { ok: false, status: 401, error: 'Сессия устройства завершена или отозвана. Выполните повторный вход.' };
  }
  return access;
}

export async function verifyOwnerAccess(
  authHeader: string | undefined,
  deps: VerifyAnalyzeAccessDeps = {},
  options: { sessionId?: unknown; requireSession?: boolean } = {},
): Promise<VerifyAccessOutcome> {
  const outcome = await verifyAnalyzeAccess(
    authHeader,
    { requireAnalyzePermission: false, sessionId: options.sessionId, requireSession: options.requireSession },
    deps,
  );
  if (!outcome.ok) return outcome;
  if (!outcome.isPrimaryOwner && !outcome.isFullOwner) {
    return {
      ok: false,
      status: 403,
      error: 'Управление нейросетями доступно только владельцу палаты.',
    };
  }
  return outcome;
}
