import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { createDemoSeedActs, createDemoSeedCases } from '../data/seedLegislation';
import { createDefaultCharterConfig } from '../utils/defaultCharter';
import type {
  ChamberInvite,
  ChamberMember,
  ChamberRole,
  CharterConfig,
  CharterMode,
  EditionStatus,
  HierarchyLevel,
  LawAct,
  LegalCaseRecord,
} from '../types/legal';
import {
  chunkTextForFirestore,
  parseLegislationText,
  reconstructTextFromChunks,
} from '../utils/legalParser';

const LOCAL_ACTS_KEY = 'vs_orlando_acts_v1';
const LOCAL_CASES_KEY = 'vs_orlando_cases_v1';
const LOCAL_CHARTER_KEY = 'vs_orlando_charter_v1';

export interface ChamberSummary {
  id: string;
  title: string;
  serverName: string;
  ownerId: string;
  myRole: ChamberRole;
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

// --- Local Sandbox Persistence ---
export function loadLocalActs(): LawAct[] {
  try {
    const raw = localStorage.getItem(LOCAL_ACTS_KEY);
    if (!raw) {
      const seed = createDemoSeedActs();
      localStorage.setItem(LOCAL_ACTS_KEY, JSON.stringify(seed));
      return seed;
    }
    const parsed = JSON.parse(raw) as LawAct[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return createDemoSeedActs();
  }
}

export function saveLocalActs(acts: LawAct[]): void {
  localStorage.setItem(LOCAL_ACTS_KEY, JSON.stringify(acts));
}

export function loadLocalCases(): LegalCaseRecord[] {
  try {
    const raw = localStorage.getItem(LOCAL_CASES_KEY);
    if (!raw) {
      const seed = createDemoSeedCases();
      localStorage.setItem(LOCAL_CASES_KEY, JSON.stringify(seed));
      return seed;
    }
    const parsed = JSON.parse(raw) as LegalCaseRecord[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return createDemoSeedCases();
  }
}

export function saveLocalCases(cases: LegalCaseRecord[]): void {
  localStorage.setItem(LOCAL_CASES_KEY, JSON.stringify(cases));
}

export function loadLocalCharter(): CharterConfig {
  try {
    const raw = localStorage.getItem(LOCAL_CHARTER_KEY);
    if (!raw) return createDefaultCharterConfig();
    const parsed = JSON.parse(raw) as Partial<CharterConfig>;
    const mode: CharterMode =
      parsed.mode === 'custom_replace' || parsed.mode === 'custom_append'
        ? parsed.mode
        : 'default';
    return {
      mode,
      title: String(parsed.title || createDefaultCharterConfig().title).slice(0, 160),
      content: String(parsed.content || '').slice(0, 80_000),
      updatedAtMs: typeof parsed.updatedAtMs === 'number' ? parsed.updatedAtMs : Date.now(),
    };
  } catch {
    return createDefaultCharterConfig();
  }
}

export function saveLocalCharter(charter: CharterConfig): void {
  localStorage.setItem(LOCAL_CHARTER_KEY, JSON.stringify(charter));
}

// --- Firestore Cloud Chamber Persistence ---
export async function ensureUserChamber(
  user: User,
  inviteParams?: { chamberId: string; inviteCode: string } | null,
): Promise<ChamberSummary> {
  const uid = user.uid;
  const email = (user.email || 'user@example.com').slice(0, 160);
  const displayName = (user.displayName || email.split('@')[0] || 'Судья').slice(0, 100);
  const profilePath = `users/${uid}/private/profile`;

  let existingActiveChamberId: string | undefined;
  try {
    const profileSnap = await getDoc(doc(db, 'users', uid, 'private', 'profile'));
    if (profileSnap.exists()) {
      existingActiveChamberId = profileSnap.data().activeChamberId as string | undefined;
      await updateDoc(doc(db, 'users', uid, 'private', 'profile'), {
        displayName,
        email,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(doc(db, 'users', uid, 'private', 'profile'), {
        uid,
        email,
        displayName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, profilePath);
  }

  // 1. Handle invite link redemption if present
  if (inviteParams?.chamberId && inviteParams?.inviteCode) {
    const { chamberId, inviteCode } = inviteParams;
    const invitePath = `chambers/${chamberId}/invites/${inviteCode}`;
    try {
      const inviteSnap = await getDoc(doc(db, 'chambers', chamberId, 'invites', inviteCode));
      if (inviteSnap.exists() && inviteSnap.data().active === true) {
        const invitedRole = inviteSnap.data().role as 'editor' | 'analyst';
        const memberDocRef = doc(db, 'chambers', chamberId, 'members', uid);
        const existingMember = await getDoc(memberDocRef);
        if (!existingMember.exists()) {
          await setDoc(memberDocRef, {
            uid,
            displayName,
            role: invitedRole,
            inviteCode,
            addedBy: uid,
            createdAt: serverTimestamp(),
          });
        }
        await updateDoc(doc(db, 'users', uid, 'private', 'profile'), {
          activeChamberId: chamberId,
          updatedAt: serverTimestamp(),
        });
        const chamberSnap = await getDoc(doc(db, 'chambers', chamberId));
        if (chamberSnap.exists()) {
          const d = chamberSnap.data();
          return {
            id: chamberId,
            title: String(d.title),
            serverName: String(d.serverName),
            ownerId: String(d.ownerId),
            myRole: d.ownerId === uid ? 'owner' : invitedRole,
          };
        }
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, invitePath);
    }
  }

  // 2. Try loading existing activeChamberId if still accessible
  if (existingActiveChamberId) {
    try {
      const chamberSnap = await getDoc(doc(db, 'chambers', existingActiveChamberId));
      if (chamberSnap.exists()) {
        const d = chamberSnap.data();
        let myRole: ChamberRole = d.ownerId === uid ? 'owner' : 'analyst';
        if (d.ownerId !== uid) {
          const memSnap = await getDoc(
            doc(db, 'chambers', existingActiveChamberId, 'members', uid),
          );
          if (memSnap.exists()) {
            myRole = (memSnap.data().role as ChamberRole) || 'analyst';
          }
        }
        return {
          id: existingActiveChamberId,
          title: String(d.title),
          serverName: String(d.serverName),
          ownerId: String(d.ownerId),
          myRole,
        };
      }
    } catch {
      // Chamber may have been deleted or access revoked; fall through to owned/default chamber
    }
  }

  // 3. Query owned chambers
  try {
    const ownedQuery = query(
      collection(db, 'chambers'),
      where('ownerId', '==', uid),
      limit(5),
    );
    const ownedSnap = await getDocs(ownedQuery);
    if (!ownedSnap.empty) {
      const firstDoc = ownedSnap.docs[0];
      const d = firstDoc.data();
      await updateDoc(doc(db, 'users', uid, 'private', 'profile'), {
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

  // 4. Create personal / Supreme Court chamber for the user
  const chamberId = `orlando_${uid.slice(0, 14).replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const chamberPath = `chambers/${chamberId}`;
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
    await updateDoc(doc(db, 'users', uid, 'private', 'profile'), {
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
    handleFirestoreError(error, OperationType.CREATE, chamberPath);
  }
}

export async function fetchChamberActs(chamberId: string): Promise<LawAct[]> {
  const actsPath = `chambers/${chamberId}/acts`;
  try {
    const q = query(collection(db, 'chambers', chamberId, 'acts'), limit(50));
    const snap = await getDocs(q);
    const acts: LawAct[] = [];

    for (const actDoc of snap.docs) {
      const d = actDoc.data();
      const chunksPath = `chambers/${chamberId}/acts/${actDoc.id}/chunks`;
      let fullText = '';
      try {
        const chunksSnap = await getDocs(
          query(collection(db, 'chambers', chamberId, 'acts', actDoc.id, 'chunks'), limit(50)),
        );
        const rawChunks = chunksSnap.docs.map((c) => ({
          chunkIndex: Number(c.data().chunkIndex ?? 0),
          content: String(c.data().content ?? ''),
        }));
        fullText = reconstructTextFromChunks(rawChunks);
      } catch (chunkErr) {
        handleFirestoreError(chunkErr, OperationType.LIST, chunksPath);
      }

      const articles = parseLegislationText(fullText);
      acts.push({
        id: actDoc.id,
        chamberId,
        title: String(d.title),
        shortCode: String(d.shortCode),
        hierarchyLevel: Number(d.hierarchyLevel) as HierarchyLevel,
        editionDate: String(d.editionDate),
        editionStatus: d.editionStatus as EditionStatus,
        articleCount: articles.length,
        charCount: fullText.length,
        chunkCount: Number(d.chunkCount ?? 1),
        fullText,
        articles,
        authorId: String(d.authorId),
        createdAtMs: toMillis(d.createdAt),
        updatedAtMs: toMillis(d.updatedAt),
      });
    }

    return acts.sort((a, b) => a.hierarchyLevel - b.hierarchyLevel);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, actsPath);
  }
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

    // Remove existing chunks if updating, then write new chunks
    if (isUpdate) {
      const oldChunks = await getDocs(
        query(collection(db, 'chambers', chamberId, 'acts', actId, 'chunks'), limit(50)),
      );
      if (!oldChunks.empty) {
        const delBatch = writeBatch(db);
        for (const c of oldChunks.docs) {
          delBatch.delete(c.ref);
        }
        await delBatch.commit();
      }
    }

    const writeChunksBatch = writeBatch(db);
    chunks.forEach((content, index) => {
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
    const chunksSnap = await getDocs(
      query(collection(db, 'chambers', chamberId, 'acts', actId, 'chunks'), limit(50)),
    );
    if (!chunksSnap.empty) {
      const batch = writeBatch(db);
      for (const c of chunksSnap.docs) {
        batch.delete(c.ref);
      }
      await batch.commit();
    }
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

export async function fetchChamberAccess(
  chamberId: string,
  canManageInvites: boolean,
): Promise<{ members: ChamberMember[]; invites: ChamberInvite[] }> {
  const membersPath = `chambers/${chamberId}/members`;
  try {
    const membersSnap = await getDocs(query(collection(db, 'chambers', chamberId, 'members'), limit(50)));
    const members: ChamberMember[] = membersSnap.docs.map((d) => {
      const data = d.data();
      return {
        uid: String(data.uid),
        displayName: String(data.displayName),
        role: data.role as ChamberRole,
        addedBy: String(data.addedBy),
        createdAtMs: toMillis(data.createdAt),
      };
    });

    let invites: ChamberInvite[] = [];
    if (canManageInvites) {
      const invitesSnap = await getDocs(
        query(collection(db, 'chambers', chamberId, 'invites'), limit(30)),
      );
      invites = invitesSnap.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          chamberId,
          invitedEmail: String(data.invitedEmail),
          role: data.role as 'editor' | 'analyst',
          active: Boolean(data.active),
          createdAtMs: toMillis(data.createdAt),
        };
      });
    }

    return { members, invites };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, membersPath);
  }
}

export async function createChamberInvite(
  chamberId: string,
  invitedEmail: string,
  role: 'editor' | 'analyst',
  uid: string,
): Promise<ChamberInvite> {
  const inviteId = makeSafeId('inv');
  const invitePath = `chambers/${chamberId}/invites/${inviteId}`;
  const emailValue = (invitedEmail.trim().toLowerCase() || '*').slice(0, 160);
  try {
    await setDoc(doc(db, 'chambers', chamberId, 'invites', inviteId), {
      chamberId,
      invitedEmail: emailValue,
      role,
      createdBy: uid,
      active: true,
      createdAt: serverTimestamp(),
    });
    return {
      id: inviteId,
      chamberId,
      invitedEmail: emailValue,
      role,
      active: true,
      createdAtMs: Date.now(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, invitePath);
  }
}

export async function revokeChamberInvite(chamberId: string, inviteId: string): Promise<void> {
  const invitePath = `chambers/${chamberId}/invites/${inviteId}`;
  try {
    await deleteDoc(doc(db, 'chambers', chamberId, 'invites', inviteId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, invitePath);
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
