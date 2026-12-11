import fs from 'node:fs';
import path from 'node:path';
import { cert, getApp, getApps, initializeApp, type App, type ServiceAccount } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { getAuth, type Auth } from 'firebase-admin/auth';

export interface AuditLogInput {
  uid: string;
  userEmail: string;
  userName?: string;
  mode: string;
  provider: string;
  providerType: string;
  model: string;
  fallbackUsed: boolean;
  externalUsed: boolean;
  promptTokens: number;
  cachedTokens: number;
  candidatesTokens: number;
  totalTokens: number;
}

export interface AuditLogRecord extends AuditLogInput {
  id: string;
  chamberId: string;
  createdAtMs: number;
}

interface FirebaseClientConfig {
  projectId: string;
  firestoreDatabaseId: string;
}

let cachedFbClientConfig: FirebaseClientConfig | null = null;

function getFirebaseClientConfig(): FirebaseClientConfig {
  if (cachedFbClientConfig) return cachedFbClientConfig;
  const raw = fs.readFileSync(
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    'utf8',
  );
  cachedFbClientConfig = JSON.parse(raw) as FirebaseClientConfig;
  return cachedFbClientConfig;
}

export function parseServiceAccountEnv(raw: string | undefined): ServiceAccount | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;

  const tryParseJson = (str: string): Record<string, unknown> | null => {
    try {
      const parsed = JSON.parse(str);
      if (parsed && typeof parsed === 'object') {
        return parsed as Record<string, unknown>;
      }
      return null;
    } catch {
      return null;
    }
  };

  let obj = tryParseJson(trimmed);
  if (!obj && /^[A-Za-z0-9+/=]+$/.test(trimmed)) {
    try {
      const decoded = Buffer.from(trimmed, 'base64').toString('utf8');
      obj = tryParseJson(decoded);
    } catch {
      obj = null;
    }
  }

  if (!obj) return null;
  const projectId = typeof obj.project_id === 'string' ? obj.project_id : typeof obj.projectId === 'string' ? obj.projectId : '';
  const clientEmail = typeof obj.client_email === 'string' ? obj.client_email : typeof obj.clientEmail === 'string' ? obj.clientEmail : '';
  const rawPrivateKey = typeof obj.private_key === 'string' ? obj.private_key : typeof obj.privateKey === 'string' ? obj.privateKey : '';

  if (!projectId || !clientEmail || !rawPrivateKey) {
    return null;
  }

  const privateKey = rawPrivateKey.replace(/\\n/g, '\n');
  return {
    projectId,
    clientEmail,
    privateKey,
  };
}

/**
 * The app's Firebase config is the source of truth for the Firestore project.
 * A service account may belong to a different project while being granted
 * cross-project access through IAM; its project_id must not silently redirect
 * application data to that service account's home project.
 */
export function resolveFirebaseAdminProjectId(
  configuredProjectId: string,
  serviceAccountProjectId?: string,
): string {
  return configuredProjectId.trim() || (serviceAccountProjectId || '').trim();
}

let adminDbCache: Firestore | null | undefined;
let adminInitErrorLogged = false;

export function getAdminFirestore(
  env: NodeJS.ProcessEnv = process.env,
): Firestore | null {
  if (adminDbCache !== undefined) return adminDbCache;

  const sa = parseServiceAccountEnv(env.FIREBASE_SERVICE_ACCOUNT);
  if (!sa) {
    adminDbCache = null;
    return null;
  }

  try {
    const clientCfg = getFirebaseClientConfig();
    const appName = 'mini-pvs-admin';
    const projectId = resolveFirebaseAdminProjectId(clientCfg.projectId, sa.projectId);
    const dbId = clientCfg.firestoreDatabaseId || '(default)';
    if (sa.projectId && projectId !== sa.projectId) {
      console.warn(
        'Firebase Admin service-account project differs from the app project; using the app-configured project.',
        { serviceAccountProjectId: sa.projectId, firebaseProjectId: projectId, firestoreDatabaseId: dbId },
      );
    }
    const existing = getApps().find((a) => a.name === appName);
    const app: App = existing
      ? existing
      : initializeApp(
          {
            credential: cert(sa),
            projectId,
          },
          appName,
        );
    adminDbCache = getFirestore(app, dbId);
    return adminDbCache;
  } catch (err) {
    if (!adminInitErrorLogged) {
      adminInitErrorLogged = true;
      console.error(
        'Firebase Admin SDK initialization failed, using in-memory fallback:',
        err instanceof Error ? err.message : String(err),
      );
    }
    adminDbCache = null;
    return null;
  }
}

export function getAdminAuth(env: NodeJS.ProcessEnv = process.env): Auth | null {
  // Initialize the shared Admin app through the same validated service-account path.
  const db = getAdminFirestore(env);
  if (!db) return null;
  const app = getApps().find((candidate) => candidate.name === 'mini-pvs-admin');
  return app ? getAuth(app) : null;
}

export function isAdminFirestoreConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(parseServiceAccountEnv(env.FIREBASE_SERVICE_ACCOUNT));
}

// In-memory ring buffer fallback (per chamber, max 200 records)
const memoryAuditLogs = new Map<string, AuditLogRecord[]>();
const MAX_MEMORY_AUDIT_ENTRIES = 200;

function makeMemoryAuditId(): string {
  return `log_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export async function writeAuditLogEntry(
  chamberId: string,
  entry: AuditLogInput,
): Promise<{ persistent: boolean }> {
  if (!chamberId || !/^[a-zA-Z0-9_-]{1,128}$/.test(chamberId)) {
    return { persistent: false };
  }

  const createdAtMs = Date.now();
  const safeRecord: AuditLogRecord = {
    id: makeMemoryAuditId(),
    chamberId,
    uid: entry.uid.slice(0, 128),
    userEmail: entry.userEmail.slice(0, 160),
    userName: (entry.userName || '').slice(0, 100),
    mode: entry.mode.slice(0, 40),
    provider: entry.provider.slice(0, 60),
    providerType: entry.providerType.slice(0, 40),
    model: entry.model.slice(0, 120),
    fallbackUsed: Boolean(entry.fallbackUsed),
    externalUsed: Boolean(entry.externalUsed),
    promptTokens: Math.max(0, Math.floor(Number(entry.promptTokens) || 0)),
    cachedTokens: Math.max(0, Math.floor(Number(entry.cachedTokens) || 0)),
    candidatesTokens: Math.max(0, Math.floor(Number(entry.candidatesTokens) || 0)),
    totalTokens: Math.max(0, Math.floor(Number(entry.totalTokens) || 0)),
    createdAtMs,
  };

  // Always update in-memory buffer for quick fallback visibility
  const existingMem = memoryAuditLogs.get(chamberId) || [];
  existingMem.unshift(safeRecord);
  if (existingMem.length > MAX_MEMORY_AUDIT_ENTRIES) {
    existingMem.length = MAX_MEMORY_AUDIT_ENTRIES;
  }
  memoryAuditLogs.set(chamberId, existingMem);

  const db = getAdminFirestore();
  if (!db) {
    return { persistent: false };
  }

  try {
    const ref = db.collection(`chambers/${chamberId}/auditLogs`).doc(safeRecord.id);
    await ref.set({
      chamberId: safeRecord.chamberId,
      uid: safeRecord.uid,
      userEmail: safeRecord.userEmail,
      userName: safeRecord.userName || '',
      mode: safeRecord.mode,
      provider: safeRecord.provider,
      providerType: safeRecord.providerType,
      model: safeRecord.model,
      fallbackUsed: safeRecord.fallbackUsed,
      externalUsed: safeRecord.externalUsed,
      promptTokens: safeRecord.promptTokens,
      cachedTokens: safeRecord.cachedTokens,
      candidatesTokens: safeRecord.candidatesTokens,
      totalTokens: safeRecord.totalTokens,
      createdAtMs: safeRecord.createdAtMs,
      createdAt: new Date(safeRecord.createdAtMs),
    });
    return { persistent: true };
  } catch (err) {
    console.error(
      'Failed to write auditLog to Firestore:',
      err instanceof Error ? err.message : String(err),
    );
    return { persistent: false };
  }
}

export async function readAuditLogsForChamber(
  chamberId: string,
  limitCount: number = 50,
): Promise<{ entries: AuditLogRecord[]; persistent: boolean }> {
  const safeLimit = Math.min(100, Math.max(1, Math.floor(limitCount)));
  const db = getAdminFirestore();
  if (!db) {
    const mem = memoryAuditLogs.get(chamberId) || [];
    return {
      entries: mem.slice(0, safeLimit),
      persistent: false,
    };
  }

  try {
    const snap = await db
      .collection(`chambers/${chamberId}/auditLogs`)
      .orderBy('createdAtMs', 'desc')
      .limit(safeLimit)
      .get();

    const entries: AuditLogRecord[] = snap.docs.map((docSnap) => {
      const d = docSnap.data();
      return {
        id: docSnap.id,
        chamberId: String(d.chamberId || chamberId),
        uid: String(d.uid || ''),
        userEmail: String(d.userEmail || ''),
        userName: String(d.userName || ''),
        mode: String(d.mode || 'analysis'),
        provider: String(d.provider || ''),
        providerType: String(d.providerType || ''),
        model: String(d.model || ''),
        fallbackUsed: Boolean(d.fallbackUsed),
        externalUsed: Boolean(d.externalUsed),
        promptTokens: Number(d.promptTokens || 0),
        cachedTokens: Number(d.cachedTokens || 0),
        candidatesTokens: Number(d.candidatesTokens || 0),
        totalTokens: Number(d.totalTokens || 0),
        createdAtMs: Number(d.createdAtMs || 0),
      };
    });

    return { entries, persistent: true };
  } catch (err) {
    console.error(
      'Failed to read auditLogs from Firestore, falling back to memory:',
      err instanceof Error ? err.message : String(err),
    );
    const mem = memoryAuditLogs.get(chamberId) || [];
    return {
      entries: mem.slice(0, safeLimit),
      persistent: false,
    };
  }
}

export function clearMemoryAuditLogs(): void {
  memoryAuditLogs.clear();
}
