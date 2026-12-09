import fs from 'node:fs';
import path from 'node:path';
import { parseLegislationText, reconstructTextFromChunks } from '../src/utils/legalParser';
import type { EditionStatus, HierarchyLevel, LawAct } from '../src/types/legal';

export const CHAMBER_ACTS_CACHE_TTL_MS = 5 * 60 * 1000;

interface FirebaseClientConfig {
  projectId: string;
  firestoreDatabaseId: string;
}

interface FirestoreRestValue {
  stringValue?: string;
  integerValue?: string | number;
  timestampValue?: string;
}

interface FirestoreRestDocument {
  name?: string;
  fields?: Record<string, FirestoreRestValue>;
  createTime?: string;
  updateTime?: string;
}

export interface CachedChamberEntry {
  acts: LawAct[];
  updatedAtSignatures: Map<string, string>;
  fetchedAtMs: number;
  dirty: boolean;
}

const chamberActsCache = new Map<string, CachedChamberEntry>();

let cachedFbConfig: FirebaseClientConfig | null = null;

function getFirebaseConfig(): FirebaseClientConfig {
  if (cachedFbConfig) return cachedFbConfig;
  const raw = fs.readFileSync(
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    'utf8',
  );
  cachedFbConfig = JSON.parse(raw) as FirebaseClientConfig;
  return cachedFbConfig;
}

export function extractDocIdFromName(name: string | undefined): string {
  if (!name) return '';
  const idx = name.lastIndexOf('/');
  return idx >= 0 ? name.slice(idx + 1) : name;
}

export function getActUpdatedAtSignature(doc: FirestoreRestDocument): string {
  return (
    doc.fields?.updatedAt?.timestampValue ||
    doc.updateTime ||
    doc.createTime ||
    ''
  );
}

function parseTimestampToMs(iso: string | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

async function listFirestoreDocumentsPaginated(
  idToken: string,
  collectionPath: string,
  fetchImpl: typeof fetch = fetch,
): Promise<FirestoreRestDocument[]> {
  const cfg = getFirebaseConfig();
  const dbId = cfg.firestoreDatabaseId || '(default)';
  const encodedPath = collectionPath
    .split('/')
    .map((s) => encodeURIComponent(s))
    .join('/');

  const docs: FirestoreRestDocument[] = [];
  let pageToken = '';

  do {
    const params = new URLSearchParams({ pageSize: '100' });
    if (pageToken) {
      params.set('pageToken', pageToken);
    }
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      cfg.projectId,
    )}/databases/${encodeURIComponent(dbId)}/documents/${encodedPath}?${params.toString()}`;

    const res = await fetchImpl(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
      signal: AbortSignal.timeout(20_000),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Firestore read ${collectionPath} failed (${res.status}): ${text.slice(0, 200)}`);
    }

    const data = (await res.json()) as {
      documents?: FirestoreRestDocument[];
      nextPageToken?: string;
    };

    if (Array.isArray(data.documents)) {
      docs.push(...data.documents);
    }
    pageToken = data.nextPageToken || '';
  } while (pageToken);

  return docs;
}

export interface ActsCacheDeps {
  listActDocs?: (chamberId: string, idToken: string) => Promise<FirestoreRestDocument[]>;
  listChunkDocs?: (
    chamberId: string,
    actId: string,
    idToken: string,
  ) => Promise<FirestoreRestDocument[]>;
  now?: () => number;
}

export function invalidateChamberActsCache(chamberId?: string): void {
  if (chamberId) {
    const existing = chamberActsCache.get(chamberId);
    if (existing) {
      existing.dirty = true;
    }
  } else {
    chamberActsCache.clear();
  }
}

export function getChamberActsCacheEntry(chamberId: string): CachedChamberEntry | undefined {
  return chamberActsCache.get(chamberId);
}

export async function getChamberActsCached(
  chamberId: string,
  idToken: string,
  deps: ActsCacheDeps = {},
): Promise<LawAct[]> {
  if (!chamberId || !/^[a-zA-Z0-9_-]{1,128}$/.test(chamberId)) {
    return [];
  }

  const now = deps.now || Date.now;
  const currentMs = now();
  const cached = chamberActsCache.get(chamberId);

  if (
    cached &&
    !cached.dirty &&
    currentMs - cached.fetchedAtMs < CHAMBER_ACTS_CACHE_TTL_MS
  ) {
    return cached.acts;
  }

  const listActs =
    deps.listActDocs ||
    ((cId, token) => listFirestoreDocumentsPaginated(token, `chambers/${cId}/acts`));
  const listChunks =
    deps.listChunkDocs ||
    ((cId, actId, token) =>
      listFirestoreDocumentsPaginated(token, `chambers/${cId}/acts/${actId}/chunks`));

  const actDocs = await listActs(chamberId, idToken);
  const prevById = new Map<string, LawAct>();
  if (cached) {
    for (const act of cached.acts) {
      prevById.set(act.id, act);
    }
  }

  const nextActs: LawAct[] = [];
  const nextSignatures = new Map<string, string>();

  for (const actDoc of actDocs) {
    const actId = extractDocIdFromName(actDoc.name);
    if (!actId) continue;

    const sig = getActUpdatedAtSignature(actDoc);
    nextSignatures.set(actId, sig);

    const prevSig = cached?.updatedAtSignatures.get(actId);
    const prevAct = prevById.get(actId);

    // Reuse parsed act & chunk text if updatedAt has not changed
    if (prevAct && prevSig !== undefined && prevSig === sig && sig !== '') {
      nextActs.push(prevAct);
      continue;
    }

    const fields = actDoc.fields || {};
    const chunkDocs = await listChunks(chamberId, actId, idToken);
    const rawChunks = chunkDocs.map((c) => ({
      chunkIndex: Number(c.fields?.chunkIndex?.integerValue ?? 0),
      content: String(c.fields?.content?.stringValue ?? ''),
    }));
    const fullText = reconstructTextFromChunks(rawChunks);
    const articles = parseLegislationText(fullText);

    const hLevel = Number(fields.hierarchyLevel?.integerValue ?? 3);
    const hierarchyLevel = (hLevel >= 1 && hLevel <= 8 ? hLevel : 3) as HierarchyLevel;
    const statusRaw = String(fields.editionStatus?.stringValue ?? 'unverified');
    const editionStatus: EditionStatus =
      statusRaw === 'active' || statusRaw === 'archived' ? statusRaw : 'unverified';

    nextActs.push({
      id: actId,
      chamberId,
      title: String(fields.title?.stringValue || 'Без названия'),
      shortCode: String(fields.shortCode?.stringValue || 'НПА'),
      hierarchyLevel,
      editionDate: String(fields.editionDate?.stringValue || 'Не указана'),
      editionStatus,
      articleCount: articles.length,
      charCount: fullText.length,
      chunkCount: Number(fields.chunkCount?.integerValue ?? rawChunks.length) || 1,
      fullText,
      articles,
      authorId: String(fields.authorId?.stringValue || ''),
      createdAtMs: parseTimestampToMs(
        fields.createdAt?.timestampValue || actDoc.createTime,
      ),
      updatedAtMs: parseTimestampToMs(sig),
    });
  }

  nextActs.sort((a, b) => {
    if (a.hierarchyLevel !== b.hierarchyLevel) {
      return a.hierarchyLevel - b.hierarchyLevel;
    }
    return a.id.localeCompare(b.id);
  });

  chamberActsCache.set(chamberId, {
    acts: nextActs,
    updatedAtSignatures: nextSignatures,
    fetchedAtMs: currentMs,
    dirty: false,
  });

  return nextActs;
}
