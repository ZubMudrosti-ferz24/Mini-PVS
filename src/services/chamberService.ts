import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  documentId,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type CollectionReference,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { authenticatedApiFetch, ensureDeviceSession } from './sessionClient';
import { collectPaginatedDocs } from '../utils/pagination';
import { createDefaultCharterConfig } from '../utils/defaultCharter';
import {
  createEmptyPermissions,
  createFullOwnerPermissions,
  isPrimaryOwnerEmail,
  normalizePermissions,
} from '../utils/permissions';
import type {
  AccessRequestRecord,
  AccessStatus,
  ChamberLlmSettings,
  ChamberRole,
  CharterConfig,
  CharterMode,
  EditionStatus,
  HierarchyLevel,
  LawAct,
  LegalCaseRecord,
  UserPermissions,
} from '../types/legal';
import {
  chunkTextForFirestore,
  parseLegislationText,
  reconstructTextFromChunks,
} from '../utils/legalParser';

export interface ChamberSummary {
  id: string;
  title: string;
  serverName: string;
  ownerId: string;
  myRole: ChamberRole;
}

export interface UserAccessSession {
  access: AccessRequestRecord;
  chamber: ChamberSummary | null;
}

function toMillis(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (typeof val === 'number') return val;
  return Date.now();
}

export function makeSafeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const time = Date.now().toString(36);
  return `${prefix}_${time}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

function parseAccessRequestData(uid: string, data: Record<string, unknown>): AccessRequestRecord {
  const statusRaw = String(data.status || 'pending');
  const status: AccessStatus =
    statusRaw === 'approved' || statusRaw === 'rejected' || statusRaw === 'blocked' ? statusRaw : 'pending';
  const rawPerms = (data.permissions || {}) as Partial<UserPermissions>;
  return {
    uid: String(data.uid || uid),
    email: String(data.email || ''),
    displayName: String(data.displayName || 'Пользователь'),
    status,
    chamberId: String(data.chamberId || ''),
    permissions: normalizePermissions(rawPerms),
    reviewedBy: typeof data.reviewedBy === 'string' ? data.reviewedBy : undefined,
    requestedAtMs: toMillis(data.requestedAt),
    updatedAtMs: toMillis(data.updatedAt),
  };
}

async function ensureOwnerChamber(user: User, email: string, displayName: string): Promise<ChamberSummary> {
  const uid = user.uid;
  const profileRef = doc(db, 'users', uid, 'private', 'profile');
  let existingActiveChamberId: string | undefined;

  try {
    const profileSnap = await getDoc(profileRef);
    if (profileSnap.exists()) {
      const profileData = profileSnap.data();
      existingActiveChamberId = profileData.activeChamberId as string | undefined;
      if (profileData.displayName !== displayName || profileData.email !== email) {
        await updateDoc(profileRef, {
          displayName,
          email,
          updatedAt: serverTimestamp(),
        });
      }
    } else {
      await setDoc(profileRef, {
        uid,
        email,
        displayName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${uid}/private/profile`);
  }

  if (existingActiveChamberId) {
    try {
      const chamberSnap = await getDoc(doc(db, 'chambers', existingActiveChamberId));
      if (chamberSnap.exists()) {
        const d = chamberSnap.data();
        return {
          id: existingActiveChamberId,
          title: String(d.title),
          serverName: String(d.serverName),
          ownerId: String(d.ownerId),
          myRole: 'owner',
        };
      }
    } catch {
      // Fall through to query or create
    }
  }

  try {
    const ownedQuery = query(collection(db, 'chambers'), where('ownerId', '==', uid), limit(5));
    const ownedSnap = await getDocs(ownedQuery);
    if (!ownedSnap.empty) {
      const firstDoc = ownedSnap.docs[0];
      const d = firstDoc.data();
      await updateDoc(profileRef, {
        activeChamberId: firstDoc.id,
        updatedAt: serverTimestamp(),
      });
      return {
        id: firstDoc.id,
        title: String(d.title),
        serverName: String(d.serverName),
        ownerId: String(d.ownerId),
        myRole: 'owner',
      };
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'chambers');
  }

  const chamberId = `orlando_${uid.slice(0, 14).replace(/[^a-zA-Z0-9_-]/g, '')}`;
  try {
    await setDoc(doc(db, 'chambers', chamberId), {
      title: 'Верховный суд штата San Andreas',
      serverName: 'Majestic RP · Orlando',
      ownerId: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await setDoc(doc(db, 'chambers', chamberId, 'members', uid), {
      uid,
      displayName,
      role: 'owner',
      addedBy: uid,
      createdAt: serverTimestamp(),
    });
    await updateDoc(profileRef, {
      activeChamberId: chamberId,
      updatedAt: serverTimestamp(),
    });
    return {
      id: chamberId,
      title: 'Верховный суд штата San Andreas',
      serverName: 'Majestic RP · Orlando',
      ownerId: uid,
      myRole: 'owner',
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `chambers/${chamberId}`);
  }
}

export async function resolveUserAccessSession(user: User): Promise<UserAccessSession> {
  const uid = user.uid;
  const email = (user.email || '').trim().slice(0, 160);
  if (!email) {
    throw new Error('Учётная запись Google не содержит подтверждённого email.');
  }
  const displayName = (user.displayName || email.split('@')[0] || 'Пользователь').slice(0, 100);
  const accessRef = doc(db, 'accessRequests', uid);
  const accessPath = `accessRequests/${uid}`;

  if (isPrimaryOwnerEmail(email)) {
    const chamber = await ensureOwnerChamber(user, email, displayName);
    const fullPerms = createFullOwnerPermissions();

    try {
      const existingSnap = await getDoc(accessRef);
      if (existingSnap.exists()) {
        const existingData = existingSnap.data();
        const permissionsChanged =
          JSON.stringify(normalizePermissions(existingData.permissions as Partial<UserPermissions>)) !==
          JSON.stringify(fullPerms);
        const accessNeedsUpdate =
          existingData.status !== 'approved' ||
          existingData.chamberId !== chamber.id ||
          existingData.reviewedBy !== uid ||
          existingData.displayName !== displayName ||
          existingData.email !== email ||
          permissionsChanged;

        if (accessNeedsUpdate) {
          await updateDoc(accessRef, {
            status: 'approved',
            chamberId: chamber.id,
            permissions: fullPerms,
            reviewedBy: uid,
            displayName,
            email,
            updatedAt: serverTimestamp(),
          });
        }
      } else {
        await setDoc(accessRef, {
          uid,
          email,
          displayName,
          status: 'approved',
          chamberId: chamber.id,
          permissions: fullPerms,
          reviewedBy: uid,
          requestedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, accessPath);
    }

    const now = Date.now();
    return {
      access: {
        uid,
        email,
        displayName,
        status: 'approved',
        chamberId: chamber.id,
        permissions: fullPerms,
        reviewedBy: uid,
        requestedAtMs: now,
        updatedAtMs: now,
      },
      chamber,
    };
  }

  // Non-owner flow: isolate private profile and submit/fetch /accessRequests/{uid}
  const profileRef = doc(db, 'users', uid, 'private', 'profile');
  try {
    const profileSnap = await getDoc(profileRef);
    if (profileSnap.exists()) {
      const profileData = profileSnap.data();
      if (profileData.displayName !== displayName || profileData.email !== email) {
        await updateDoc(profileRef, {
          displayName,
          email,
          updatedAt: serverTimestamp(),
        });
      }
    } else {
      await setDoc(profileRef, {
        uid,
        email,
        displayName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${uid}/private/profile`);
  }

  let accessRecord: AccessRequestRecord;
  try {
    const snap = await getDoc(accessRef);
    if (!snap.exists()) {
      const emptyPerms = createEmptyPermissions();
      await setDoc(accessRef, {
        uid,
        email,
        displayName,
        status: 'pending',
        chamberId: '',
        permissions: emptyPerms,
        requestedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      const now = Date.now();
      accessRecord = {
        uid,
        email,
        displayName,
        status: 'pending',
        chamberId: '',
        permissions: emptyPerms,
        requestedAtMs: now,
        updatedAtMs: now,
      };
    } else {
      accessRecord = parseAccessRequestData(uid, snap.data() as Record<string, unknown>);
      if (accessRecord.displayName !== displayName || accessRecord.email !== email) {
        await updateDoc(accessRef, {
          displayName,
          email,
          updatedAt: serverTimestamp(),
        });
        accessRecord = { ...accessRecord, displayName, email };
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, accessPath);
  }

  if (accessRecord.status !== 'approved' || !accessRecord.chamberId) {
    return { access: accessRecord, chamber: null };
  }

  try {
    const chamberSnap = await getDoc(doc(db, 'chambers', accessRecord.chamberId));
    if (!chamberSnap.exists()) {
      return { access: accessRecord, chamber: null };
    }
    const d = chamberSnap.data();
    return {
      access: accessRecord,
      chamber: {
        id: accessRecord.chamberId,
        title: String(d.title),
        serverName: String(d.serverName),
        ownerId: String(d.ownerId),
        myRole: accessRecord.permissions.fullOwner
          ? 'owner'
          : accessRecord.permissions.editLaws
          ? 'editor'
          : 'analyst',
      },
    };
  } catch {
    return { access: accessRecord, chamber: null };
  }
}

export function subscribeMyAccessRequest(
  user: User,
  initialStatus: AccessStatus,
  onUpdate: (record: AccessRequestRecord) => void,
  onError?: (err: Error) => void,
): () => void {
  let stopped = false;
  let polling = false;
  let pollTimer: number | undefined;
  let unsubscribeSnapshot: (() => void) | undefined;

  const poll = async () => {
    if (stopped || !polling) return;
    try {
      const response = await authenticatedApiFetch('/api/access-request/me', {
        method: 'GET',
        cache: 'no-store',
      });
      const payload = await response.json().catch(() => ({})) as {
        access?: AccessRequestRecord;
        error?: string;
      };
      if (!response.ok || !payload.access) {
        throw new Error(payload.error || 'Не удалось проверить статус доступа.');
      }
      if (!stopped) onUpdate(payload.access);
    } catch (error) {
      if (!stopped && onError) {
        onError(error instanceof Error ? error : new Error('Ошибка проверки доступа.'));
      }
    }
  };

  const startPolling = () => {
    if (stopped || polling) return;
    polling = true;
    unsubscribeSnapshot?.();
    unsubscribeSnapshot = undefined;
    void poll();
    pollTimer = window.setInterval(() => { void poll(); }, 15_000);
  };

  if (initialStatus === 'approved') {
    startPolling();
  } else {
    const ref = doc(db, 'accessRequests', user.uid);
    unsubscribeSnapshot = onSnapshot(
      ref,
      (snap) => {
        if (!snap.exists() || stopped) return;
        const record = parseAccessRequestData(user.uid, snap.data() as Record<string, unknown>);
        if (record.status === 'approved') {
          void ensureDeviceSession(user)
            .then(() => {
              if (stopped) return;
              onUpdate(record);
              startPolling();
            })
            .catch((error) => {
              if (!stopped && onError) {
                onError(error instanceof Error ? error : new Error('Не удалось создать сессию устройства.'));
              }
            });
        } else {
          onUpdate(record);
        }
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.GET, `accessRequests/${user.uid}`);
        } catch (wrapped) {
          if (onError && wrapped instanceof Error) onError(wrapped);
        }
      },
    );
  }

  return () => {
    stopped = true;
    unsubscribeSnapshot?.();
    if (pollTimer !== undefined) window.clearInterval(pollTimer);
  };
}

export function subscribeAllAccessRequests(
  onUpdate: (records: AccessRequestRecord[]) => void,
  onError?: (err: Error) => void,
): () => void {
  let stopped = false;
  let loading = false;
  const load = async () => {
    if (stopped || loading) return;
    loading = true;
    try {
      const response = await authenticatedApiFetch('/api/access-requests', { cache: 'no-store' });
      const payload = await response.json() as { requests?: AccessRequestRecord[]; error?: string };
      if (!response.ok) throw new Error(payload.error || 'Не удалось загрузить заявки.');
      if (!stopped) onUpdate(Array.isArray(payload.requests) ? payload.requests : []);
    } catch (error) {
      if (!stopped && onError) onError(error instanceof Error ? error : new Error('Ошибка загрузки заявок.'));
    } finally {
      loading = false;
    }
  };
  void load();
  const timer = window.setInterval(() => { void load(); }, 20_000);
  return () => {
    stopped = true;
    window.clearInterval(timer);
  };
}

export async function updateAccessRequestPermissions(
  targetUid: string,
  chamberId: string,
  status: AccessStatus,
  permissions: UserPermissions,
): Promise<void> {
  const response = await authenticatedApiFetch(`/api/access-requests/${encodeURIComponent(targetUid)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status, chamberId, permissions }),
  });
  const payload = await response.json().catch(() => ({})) as { error?: string };
  if (!response.ok) throw new Error(payload.error || 'Не удалось обновить права доступа.');
}

export async function deleteAccessRequestRecord(targetUid: string): Promise<void> {
  const response = await authenticatedApiFetch(`/api/access-requests/${encodeURIComponent(targetUid)}`, {
    method: 'DELETE',
  });
  const payload = await response.json().catch(() => ({})) as { error?: string };
  if (!response.ok) throw new Error(payload.error || 'Не удалось удалить заявку.');
}

export async function fetchChamberById(
  chamberId: string,
  _permissions: UserPermissions,
): Promise<ChamberSummary | null> {
  const response = await authenticatedApiFetch(
    `/api/chambers/${encodeURIComponent(chamberId)}/summary`,
    { method: 'GET', cache: 'no-store' },
  );
  const payload = await response.json().catch(() => ({})) as {
    chamber?: ChamberSummary;
    error?: string;
  };
  if (!response.ok) throw new Error(payload.error || 'Не удалось загрузить палату.');
  return payload.chamber || null;
}

export function isChamberActsLoadedViaClientFallback(_chamberId: string): boolean {
  return false;
}

export async function fetchChamberActs(chamberId: string, _idToken: string): Promise<LawAct[]> {
  const response = await authenticatedApiFetch(
    `/api/chambers/acts?chamberId=${encodeURIComponent(chamberId)}`,
    { method: 'GET', cache: 'no-store' },
  );
  const payload = await response.json().catch(() => ({})) as {
    acts?: LawAct[];
    error?: string;
  };
  if (!response.ok || !Array.isArray(payload.acts)) {
    throw new Error(payload.error || 'Не удалось загрузить законодательную базу.');
  }
  return payload.acts;
}

export async function saveChamberAct(
  chamberId: string,
  input: {
    id?: string;
    title: string;
    shortCode: string;
    hierarchyLevel: HierarchyLevel;
    editionDate: string;
    editionStatus: EditionStatus;
    fullText: string;
  },
  _uid: string,
): Promise<LawAct> {
  const response = await authenticatedApiFetch(
    `/api/chambers/${encodeURIComponent(chamberId)}/acts`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  );
  const payload = await response.json().catch(() => ({})) as { act?: LawAct; error?: string };
  if (!response.ok || !payload.act) {
    throw new Error(payload.error || 'Не удалось сохранить нормативный акт.');
  }
  return payload.act;
}

export async function deleteChamberAct(chamberId: string, actId: string): Promise<void> {
  const response = await authenticatedApiFetch(
    `/api/chambers/${encodeURIComponent(chamberId)}/acts/${encodeURIComponent(actId)}`,
    { method: 'DELETE' },
  );
  const payload = await response.json().catch(() => ({})) as { error?: string };
  if (!response.ok) throw new Error(payload.error || 'Не удалось удалить нормативный акт.');
}

export async function fetchChamberCases(chamberId: string): Promise<LegalCaseRecord[]> {
  const response = await authenticatedApiFetch(`/api/chambers/${encodeURIComponent(chamberId)}/cases`, {
    method: 'GET',
    cache: 'no-store',
  });
  const payload = await response.json().catch(() => ({})) as {
    cases?: LegalCaseRecord[];
    error?: string;
  };
  if (!response.ok) throw new Error(payload.error || 'Не удалось загрузить архив.');
  return Array.isArray(payload.cases) ? payload.cases : [];
}

export async function saveChamberCase(
  chamberId: string,
  record: Omit<LegalCaseRecord, 'id' | 'chamberId' | 'createdAtMs' | 'updatedAtMs'> & { id?: string },
): Promise<LegalCaseRecord> {
  const response = await authenticatedApiFetch(`/api/chambers/${encodeURIComponent(chamberId)}/cases`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(record),
  });
  const payload = await response.json().catch(() => ({})) as {
    case?: LegalCaseRecord;
    error?: string;
  };
  if (!response.ok || !payload.case) {
    throw new Error(payload.error || 'Не удалось сохранить архивную запись.');
  }
  return payload.case;
}

export async function deleteChamberCase(chamberId: string, caseId: string): Promise<void> {
  const response = await authenticatedApiFetch(
    `/api/chambers/${encodeURIComponent(chamberId)}/cases/${encodeURIComponent(caseId)}`,
    { method: 'DELETE' },
  );
  const payload = await response.json().catch(() => ({})) as { error?: string };
  if (!response.ok) throw new Error(payload.error || 'Не удалось удалить архивную запись.');
}

export async function fetchChamberCharter(chamberId: string): Promise<CharterConfig> {
  const response = await authenticatedApiFetch(
    `/api/chambers/${encodeURIComponent(chamberId)}/settings/charter`,
    { method: 'GET', cache: 'no-store' },
  );
  const payload = await response.json().catch(() => ({})) as {
    charter?: CharterConfig | null;
    error?: string;
  };
  if (!response.ok) throw new Error(payload.error || 'Не удалось загрузить регламент.');
  if (!payload.charter) return createDefaultCharterConfig();
  return payload.charter;
}

export async function saveChamberCharter(
  chamberId: string,
  charter: Omit<CharterConfig, 'updatedAtMs'>,
  _uid: string,
): Promise<CharterConfig> {
  const response = await authenticatedApiFetch(
    `/api/chambers/${encodeURIComponent(chamberId)}/settings/charter`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(charter),
    },
  );
  const payload = await response.json().catch(() => ({})) as {
    charter?: CharterConfig;
    error?: string;
  };
  if (!response.ok || !payload.charter) {
    throw new Error(payload.error || 'Не удалось сохранить регламент.');
  }
  return payload.charter;
}

export async function fetchChamberLlmSettings(
  chamberId: string,
): Promise<ChamberLlmSettings> {
  const response = await authenticatedApiFetch(
    `/api/chambers/${encodeURIComponent(chamberId)}/settings/llm`,
    { method: 'GET', cache: 'no-store' },
  );
  const payload = await response.json().catch(() => ({})) as {
    settings?: ChamberLlmSettings;
    error?: string;
  };
  if (!response.ok) throw new Error(payload.error || 'Не удалось загрузить настройки ИИ.');
  return payload.settings || { allowExternalAi: false, updatedAtMs: 0 };
}

export async function saveChamberLlmSettings(
  chamberId: string,
  allowExternalAi: boolean,
  _uid: string,
): Promise<ChamberLlmSettings> {
  const response = await authenticatedApiFetch(
    `/api/chambers/${encodeURIComponent(chamberId)}/settings/llm`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowExternalAi }),
    },
  );
  const payload = await response.json().catch(() => ({})) as {
    settings?: ChamberLlmSettings;
    error?: string;
  };
  if (!response.ok || !payload.settings) {
    throw new Error(payload.error || 'Не удалось сохранить настройки ИИ.');
  }
  return payload.settings;
}
