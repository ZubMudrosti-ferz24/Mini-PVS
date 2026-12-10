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
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import { authenticatedApiFetch } from './sessionClient';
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
  uid: string,
  onUpdate: (record: AccessRequestRecord) => void,
  onError?: (err: Error) => void,
): () => void {
  const ref = doc(db, 'accessRequests', uid);
  return onSnapshot(
    ref,
    (snap) => {
      if (snap.exists()) {
        onUpdate(parseAccessRequestData(uid, snap.data() as Record<string, unknown>));
      }
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.GET, `accessRequests/${uid}`);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
        }
      }
    },
  );
}

export function subscribeAllAccessRequests(
  chamberId: string,
  onUpdate: (records: AccessRequestRecord[]) => void,
  onError?: (err: Error) => void,
): () => void {
  const base = collection(db, 'accessRequests');
  const isPrimaryOwner = isPrimaryOwnerEmail(auth.currentUser?.email);
  const q = isPrimaryOwner
    ? query(base, limit(100))
    : query(base, where('chamberId', 'in', ['', chamberId]), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      const rows = snap.docs.map((d) =>
        parseAccessRequestData(d.id, d.data() as Record<string, unknown>),
      );
      const priority: Record<AccessStatus, number> = {
        pending: 0,
        approved: 1,
        rejected: 2,
        blocked: 3,
      };
      rows.sort((a, b) => {
        if (priority[a.status] !== priority[b.status]) {
          return priority[a.status] - priority[b.status];
        }
        return b.updatedAtMs - a.updatedAtMs;
      });
      onUpdate(rows);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, 'accessRequests');
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
        }
      }
    },
  );
}

export async function updateAccessRequestPermissions(
  targetUid: string,
  chamberId: string,
  status: AccessStatus,
  permissions: UserPermissions,
  reviewerUid: string,
): Promise<void> {
  const path = `accessRequests/${targetUid}`;
  const finalPermissions =
    status === 'rejected' || status === 'blocked' ? createEmptyPermissions() : normalizePermissions(permissions);

  try {
    await updateDoc(doc(db, 'accessRequests', targetUid), {
      status,
      chamberId: status === 'approved' ? chamberId : '',
      permissions: finalPermissions,
      reviewedBy: reviewerUid,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteAccessRequestRecord(targetUid: string): Promise<void> {
  const path = `accessRequests/${targetUid}`;
  try {
    await deleteDoc(doc(db, 'accessRequests', targetUid));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function fetchChamberById(
  chamberId: string,
  permissions: UserPermissions,
): Promise<ChamberSummary | null> {
  try {
    const chamberSnap = await getDoc(doc(db, 'chambers', chamberId));
    if (!chamberSnap.exists()) return null;
    const d = chamberSnap.data();
    return {
      id: chamberId,
      title: String(d.title),
      serverName: String(d.serverName),
      ownerId: String(d.ownerId),
      myRole: permissions.fullOwner
        ? 'owner'
        : permissions.editLaws
        ? 'editor'
        : 'analyst',
    };
  } catch {
    return null;
  }
}

async function fetchAllCollectionDocs(
  colRef: CollectionReference,
  pageSize: number = 50,
): Promise<QueryDocumentSnapshot[]> {
  return collectPaginatedDocs(async (cursor) => {
    const q = cursor
      ? query(colRef, orderBy(documentId()), startAfter(cursor), limit(pageSize))
      : query(colRef, orderBy(documentId()), limit(pageSize));
    const snap = await getDocs(q);
    return snap.docs;
  }, pageSize);
}

async function deleteAllCollectionDocs(
  colRef: CollectionReference,
  pageSize: number = 100,
): Promise<void> {
  const docs = await fetchAllCollectionDocs(colRef, pageSize);
  for (let i = 0; i < docs.length; i += 400) {
    const batch = writeBatch(db);
    for (const d of docs.slice(i, i + 400)) {
      batch.delete(d.ref);
    }
    await batch.commit();
  }
}

const clientFallbackChambers = new Set<string>();

export function isChamberActsLoadedViaClientFallback(chamberId: string): boolean {
  return clientFallbackChambers.has(chamberId);
}

async function fetchChamberActsViaClientSdk(chamberId: string): Promise<LawAct[]> {
  const actsPath = `chambers/${chamberId}/acts`;
  try {
    const actDocs = await fetchAllCollectionDocs(collection(db, 'chambers', chamberId, 'acts'), 50);
    const results = new Array<LawAct>(actDocs.length);
    let nextIndex = 0;
    const concurrency = Math.min(4, Math.max(1, actDocs.length));

    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (true) {
          const idx = nextIndex++;
          if (idx >= actDocs.length) return;
          const actDoc = actDocs[idx];
          const data = actDoc.data();
          const chunkDocs = await fetchAllCollectionDocs(
            collection(db, 'chambers', chamberId, 'acts', actDoc.id, 'chunks'),
            50,
          );
          const rawChunks = chunkDocs.map((c) => {
            const cd = c.data();
            return {
              chunkIndex: Number(cd.chunkIndex ?? 0),
              content: String(cd.content ?? ''),
            };
          });
          const fullText = reconstructTextFromChunks(rawChunks);
          const articles = parseLegislationText(fullText);
          const hLevel = Number(data.hierarchyLevel ?? 3);
          const hierarchyLevel = (hLevel >= 1 && hLevel <= 8 ? hLevel : 3) as HierarchyLevel;
          const statusRaw = String(data.editionStatus ?? 'unverified');
          const editionStatus: EditionStatus =
            statusRaw === 'active' || statusRaw === 'archived' ? statusRaw : 'unverified';

          results[idx] = {
            id: actDoc.id,
            chamberId,
            title: String(data.title || 'Без названия'),
            shortCode: String(data.shortCode || 'НПА'),
            hierarchyLevel,
            editionDate: String(data.editionDate || 'Не указана'),
            editionStatus,
            articleCount: articles.length,
            charCount: fullText.length,
            chunkCount: Number(data.chunkCount ?? rawChunks.length) || 1,
            fullText,
            articles,
            authorId: String(data.authorId || ''),
            createdAtMs: toMillis(data.createdAt),
            updatedAtMs: toMillis(data.updatedAt),
          };
        }
      }),
    );

    results.sort((a, b) =>
      a.hierarchyLevel !== b.hierarchyLevel ? a.hierarchyLevel - b.hierarchyLevel : a.id.localeCompare(b.id),
    );
    return results;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, actsPath);
  }
}

export async function fetchChamberActs(chamberId: string, idToken: string): Promise<LawAct[]> {
  let response: Response | null = null;
  try {
    response = await authenticatedApiFetch(`/api/chambers/acts?chamberId=${encodeURIComponent(chamberId)}`, {
      method: 'GET',
      cache: 'no-store',
    });
  } catch (error) {
    // Only a real fetch/network failure may use the Firestore cache fallback.
    // Missing authentication or a missing session is an authorization failure, not offline mode.
    if (!(error instanceof TypeError)) throw error;
  }

  if (response) {
    const payload = (await response.json().catch(() => ({}))) as {
      acts?: LawAct[];
      error?: string;
    };
    if (response.ok && Array.isArray(payload.acts)) {
      clientFallbackChambers.delete(chamberId);
      return payload.acts;
    }
    // Never bypass a server-side authorization/session denial via Firestore SDK.
    if (response.status < 500) {
      throw new Error(payload.error || (response.status === 401 || response.status === 403
        ? 'Доступ запрещён. Сессия устройства недействительна или завершена.'
        : 'Не удалось загрузить законодательную базу.'));
    }
  }

  const clientActs = await fetchChamberActsViaClientSdk(chamberId);
  clientFallbackChambers.add(chamberId);
  return clientActs;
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
  uid: string,
): Promise<LawAct> {
  const actId = input.id || makeSafeId('act');
  const trimmedText = input.fullText.trim();
  const articles = parseLegislationText(trimmedText);
  const chunks = chunkTextForFirestore(trimmedText, 300000);
  const actPath = `chambers/${chamberId}/acts/${actId}`;
  const isUpdate = Boolean(input.id);

  try {
    const actRef = doc(db, 'chambers', chamberId, 'acts', actId);
    if (isUpdate) {
      await updateDoc(actRef, {
        title: input.title.trim().slice(0, 200),
        shortCode: input.shortCode.trim().slice(0, 40),
        hierarchyLevel: input.hierarchyLevel,
        editionDate: (input.editionDate.trim() || 'Не указана').slice(0, 60),
        editionStatus: input.editionStatus,
        articleCount: articles.length,
        charCount: trimmedText.length,
        chunkCount: chunks.length,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(actRef, {
        chamberId,
        title: input.title.trim().slice(0, 200),
        shortCode: input.shortCode.trim().slice(0, 40),
        hierarchyLevel: input.hierarchyLevel,
        editionDate: (input.editionDate.trim() || 'Не указана').slice(0, 60),
        editionStatus: input.editionStatus,
        articleCount: articles.length,
        charCount: trimmedText.length,
        chunkCount: chunks.length,
        authorId: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    if (isUpdate) {
      await deleteAllCollectionDocs(
        collection(db, 'chambers', chamberId, 'acts', actId, 'chunks'),
        50,
      );
    }

    for (let offset = 0; offset < chunks.length; offset += 400) {
      const writeChunksBatch = writeBatch(db);
      chunks.slice(offset, offset + 400).forEach((content, localIdx) => {
        const index = offset + localIdx;
        const chunkRef = doc(db, 'chambers', chamberId, 'acts', actId, 'chunks', `chunk_${index}`);
        writeChunksBatch.set(chunkRef, {
          chamberId,
          actId,
          chunkIndex: index,
          content,
          authorId: uid,
          createdAt: serverTimestamp(),
        });
      });
      await writeChunksBatch.commit();
    }

    const now = Date.now();
    return {
      id: actId,
      chamberId,
      title: input.title.trim().slice(0, 200),
      shortCode: input.shortCode.trim().slice(0, 40),
      hierarchyLevel: input.hierarchyLevel,
      editionDate: (input.editionDate.trim() || 'Не указана').slice(0, 60),
      editionStatus: input.editionStatus,
      articleCount: articles.length,
      charCount: trimmedText.length,
      chunkCount: chunks.length,
      fullText: trimmedText,
      articles,
      authorId: uid,
      createdAtMs: now,
      updatedAtMs: now,
    };
  } catch (error) {
    handleFirestoreError(error, isUpdate ? OperationType.UPDATE : OperationType.CREATE, actPath);
  }
}

export async function deleteChamberAct(chamberId: string, actId: string): Promise<void> {
  const actPath = `chambers/${chamberId}/acts/${actId}`;
  try {
    await deleteAllCollectionDocs(
      collection(db, 'chambers', chamberId, 'acts', actId, 'chunks'),
      50,
    );
    await deleteDoc(doc(db, 'chambers', chamberId, 'acts', actId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, actPath);
  }
}

export async function fetchChamberCases(chamberId: string): Promise<LegalCaseRecord[]> {
  const casesPath = `chambers/${chamberId}/cases`;
  try {
    const q = query(
      collection(db, 'chambers', chamberId, 'cases'),
      orderBy('updatedAt', 'desc'),
      limit(50),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        chamberId,
        title: String(data.title),
        mode: data.mode,
        documentType: String(data.documentType || ''),
        inputFacts: String(data.inputFacts),
        outputMarkdown: String(data.outputMarkdown),
        citedActs: Array.isArray(data.citedActs) ? data.citedActs.map(String) : [],
        authorId: String(data.authorId),
        authorName: String(data.authorName),
        createdAtMs: toMillis(data.createdAt),
        updatedAtMs: toMillis(data.updatedAt),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, casesPath);
  }
}

export async function saveChamberCase(
  chamberId: string,
  record: Omit<LegalCaseRecord, 'id' | 'chamberId' | 'createdAtMs' | 'updatedAtMs'> & { id?: string },
): Promise<LegalCaseRecord> {
  const caseId = record.id || makeSafeId('case');
  const casePath = `chambers/${chamberId}/cases/${caseId}`;
  const isUpdate = Boolean(record.id);

  try {
    const caseRef = doc(db, 'chambers', chamberId, 'cases', caseId);
    const safeCited = record.citedActs.slice(0, 30).map((s) => s.slice(0, 200));

    if (isUpdate) {
      await updateDoc(caseRef, {
        title: record.title.slice(0, 200),
        mode: record.mode,
        documentType: record.documentType.slice(0, 80),
        inputFacts: record.inputFacts.slice(0, 40000),
        outputMarkdown: record.outputMarkdown.slice(0, 120000),
        citedActs: safeCited,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(caseRef, {
        chamberId,
        title: record.title.slice(0, 200),
        mode: record.mode,
        documentType: record.documentType.slice(0, 80),
        inputFacts: record.inputFacts.slice(0, 40000),
        outputMarkdown: record.outputMarkdown.slice(0, 120000),
        citedActs: safeCited,
        authorId: record.authorId,
        authorName: record.authorName.slice(0, 100),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    const now = Date.now();
    return {
      id: caseId,
      chamberId,
      title: record.title.slice(0, 200),
      mode: record.mode,
      documentType: record.documentType.slice(0, 80),
      inputFacts: record.inputFacts.slice(0, 40000),
      outputMarkdown: record.outputMarkdown.slice(0, 120000),
      citedActs: safeCited,
      authorId: record.authorId,
      authorName: record.authorName.slice(0, 100),
      createdAtMs: now,
      updatedAtMs: now,
    };
  } catch (error) {
    handleFirestoreError(error, isUpdate ? OperationType.UPDATE : OperationType.CREATE, casePath);
  }
}

export async function deleteChamberCase(chamberId: string, caseId: string): Promise<void> {
  const casePath = `chambers/${chamberId}/cases/${caseId}`;
  try {
    await deleteDoc(doc(db, 'chambers', chamberId, 'cases', caseId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, casePath);
  }
}

export async function fetchChamberCharter(chamberId: string): Promise<CharterConfig> {
  const charterPath = `chambers/${chamberId}/settings/charter`;
  try {
    const snap = await getDoc(doc(db, 'chambers', chamberId, 'settings', 'charter'));
    if (!snap.exists()) {
      return createDefaultCharterConfig();
    }
    const data = snap.data();
    const mode: CharterMode =
      data.mode === 'custom_replace' || data.mode === 'custom_append'
        ? data.mode
        : 'default';
    return {
      mode,
      title: String(data.title || createDefaultCharterConfig().title),
      content: String(data.content || ''),
      updatedAtMs: toMillis(data.updatedAt),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, charterPath);
  }
}

export async function saveChamberCharter(
  chamberId: string,
  charter: Omit<CharterConfig, 'updatedAtMs'>,
  uid: string,
): Promise<CharterConfig> {
  const charterPath = `chambers/${chamberId}/settings/charter`;
  try {
    const ref = doc(db, 'chambers', chamberId, 'settings', 'charter');
    const existingSnap = await getDoc(ref);
    const safeTitle = (charter.title.trim() || 'Пользовательское ТЗ').slice(0, 160);
    const safeContent = charter.content.slice(0, 80_000);

    if (existingSnap.exists()) {
      await updateDoc(ref, {
        mode: charter.mode,
        title: safeTitle,
        content: safeContent,
        authorId: uid,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        chamberId,
        mode: charter.mode,
        title: safeTitle,
        content: safeContent,
        authorId: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    return {
      mode: charter.mode,
      title: safeTitle,
      content: safeContent,
      updatedAtMs: Date.now(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, charterPath);
  }
}

export async function fetchChamberLlmSettings(
  chamberId: string,
): Promise<ChamberLlmSettings> {
  const llmPath = `chambers/${chamberId}/settings/llm`;
  try {
    const snap = await getDoc(doc(db, 'chambers', chamberId, 'settings', 'llm'));
    if (!snap.exists()) {
      return { allowExternalAi: false, updatedAtMs: 0 };
    }
    const data = snap.data();
    return {
      allowExternalAi: Boolean(data.allowExternalAi),
      updatedAtMs: toMillis(data.updatedAt),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, llmPath);
  }
}

export async function saveChamberLlmSettings(
  chamberId: string,
  allowExternalAi: boolean,
  uid: string,
): Promise<ChamberLlmSettings> {
  const llmPath = `chambers/${chamberId}/settings/llm`;
  try {
    const ref = doc(db, 'chambers', chamberId, 'settings', 'llm');
    const existingSnap = await getDoc(ref);

    if (existingSnap.exists()) {
      await updateDoc(ref, {
        allowExternalAi,
        authorId: uid,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        chamberId,
        allowExternalAi,
        authorId: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    return {
      allowExternalAi,
      updatedAtMs: Date.now(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, llmPath);
  }
}
