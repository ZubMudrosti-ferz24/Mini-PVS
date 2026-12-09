import fs from 'node:fs';
import path from 'node:path';
import { isPrimaryOwnerEmail } from '../src/utils/permissions';

interface FirebaseClientConfig {
  projectId: string;
  apiKey: string;
  firestoreDatabaseId: string;
}

export interface AccessVerificationResult {
  ok: true;
  uid: string;
  email: string;
  idToken: string;
  chamberId: string;
  isPrimaryOwner: boolean;
  isFullOwner: boolean;
}

export interface AccessVerificationFailure {
  ok: false;
  status: number;
  error: string;
}

export type VerifyAccessOutcome = AccessVerificationResult | AccessVerificationFailure;

let cachedConfig: FirebaseClientConfig | null = null;

function getFirebaseConfig(): FirebaseClientConfig {
  if (cachedConfig) return cachedConfig;
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  const raw = fs.readFileSync(configPath, 'utf8');
  cachedConfig = JSON.parse(raw) as FirebaseClientConfig;
  return cachedConfig;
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
  isFullOwner: boolean;
  chamberId: string;
  status: string;
} {
  if (!docPayload || typeof docPayload !== 'object') {
    return {
      approved: false,
      canAnalyze: false,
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
  const approved = status === 'approved';
  const canAnalyze = approved && (fullOwner || analyze);

  return { approved, canAnalyze, isFullOwner: approved && fullOwner, chamberId, status };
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
): Promise<{ ok: boolean; status: number; payload?: unknown }> {
  const config = getFirebaseConfig();
  const dbId = config.firestoreDatabaseId || '(default)';
  const encodedPath = documentPath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  const fsUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    config.projectId,
  )}/databases/${encodeURIComponent(dbId)}/documents/${encodedPath}`;

  const fsRes = await fetch(fsUrl, {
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
    const res = await fetchFirestoreDocument(
      idToken,
      `chambers/${chamberId}/settings/llm`,
    );
    if (!res.ok) return false;
    return evaluateChamberLlmSettingsDocument(res.payload);
  } catch {
    return false;
  }
}

export async function verifyAnalyzeAccess(
  authHeader: string | undefined,
  options: { requireAnalyzePermission?: boolean } = {},
): Promise<VerifyAccessOutcome> {
  const requireAnalyze = options.requireAnalyzePermission ?? true;
  const idToken = extractBearerToken(authHeader);
  if (!idToken) {
    return { ok: false, status: 401, error: 'Требуется авторизация.' };
  }

  let config: FirebaseClientConfig;
  try {
    config = getFirebaseConfig();
  } catch {
    return { ok: false, status: 500, error: 'Ошибка конфигурации авторизации.' };
  }

  try {
    const lookupRes = await fetch(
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
      }>;
    };

    const user = lookupData.users?.[0];
    if (!user?.localId || !user?.email) {
      return { ok: false, status: 401, error: 'Учётная запись не найдена.' };
    }

    if (!user.emailVerified) {
      return { ok: false, status: 403, error: 'Доступ не подтверждён.' };
    }

    if (isPrimaryOwnerEmail(user.email)) {
      let ownerChamberId = '';
      try {
        const ownerAccess = await fetchFirestoreDocument(
          idToken,
          `accessRequests/${user.localId}`,
        );
        if (ownerAccess.ok) {
          ownerChamberId = evaluateFirestoreAccessDocument(ownerAccess.payload).chamberId;
        }
      } catch {
        // Optional lookup; primary owner remains authorized
      }

      return {
        ok: true,
        uid: user.localId,
        email: user.email,
        idToken,
        chamberId: ownerChamberId,
        isPrimaryOwner: true,
        isFullOwner: true,
      };
    }

    const fsDoc = await fetchFirestoreDocument(idToken, `accessRequests/${user.localId}`);
    if (!fsDoc.ok) {
      return { ok: false, status: 403, error: 'Доступ ожидает подтверждения.' };
    }

    const evaluation = evaluateFirestoreAccessDocument(fsDoc.payload);

    if (!evaluation.approved) {
      return { ok: false, status: 403, error: 'Доступ ожидает подтверждения.' };
    }

    if (requireAnalyze && !evaluation.canAnalyze) {
      return { ok: false, status: 403, error: 'Недостаточно прав для выполнения операции.' };
    }

    return {
      ok: true,
      uid: user.localId,
      email: user.email,
      idToken,
      chamberId: evaluation.chamberId,
      isPrimaryOwner: false,
      isFullOwner: evaluation.isFullOwner,
    };
  } catch {
    return { ok: false, status: 500, error: 'Не удалось проверить права доступа.' };
  }
}

export async function verifyOwnerAccess(
  authHeader: string | undefined,
): Promise<VerifyAccessOutcome> {
  const outcome = await verifyAnalyzeAccess(authHeader, {
    requireAnalyzePermission: false,
  });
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
