import fs from 'node:fs';
import path from 'node:path';
import { parseLegislationText, reconstructTextFromChunks } from '../src/utils/legalParser';
import type { EditionStatus, HierarchyLevel, LawAct } from '../src/types/legal';
import { getAdminFirestore } from './firebaseAdmin';

export const CHAMBER_ACTS_CACHE_TTL_MS = 10 * 60 * 1000;

export class FirestorePermissionError extends Error {
  readonly status = 403;

  constructor(message: string) {
    super(message);
    this.name = 'FirestorePermissionError';
  }
}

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
// Share one cold-cache refresh between concurrent requests for the same chamber.
const chamberActsInFlight = new Map<string, Promise<LawAct[]>>();
// Prevent an older refresh from overwriting a cache invalidated by a write.
const chamberActsGeneration = new Map<string, number>();

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (true) {
      const index = nextIndex++;
      if (index >= items.length) return;
      results[index] = await mapper(items[index]);
    }
  }));
  return results;
}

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

function toRestValue(value: unknown): FirestoreRestValue | undefined {
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'number' && Number.isFinite(value)) {
    return { integerValue: String(Math.trunc(value)) };
  }
  if (value && typeof (value as { toDate?: unknown }).toDate === 'function') {
    return { timestampValue: (value as { toDate: () => Date }).toDate().toISOString() };
  }
  return undefined;
}

/**
 * Reads a collection through the Firebase Admin SDK (bypasses Firestore rules).
 * Access to the chamber is already verified by verifyAnalyzeAccess before this is called.
 * Returns null when the Admin SDK is not configured or the read failed.
 */
async function listFirestoreDocumentsViaAdmin(
  collectionPath: string,
): Promise<FirestoreRestDocument[] | null> {
  const db = getAdminFirestore();
  if (!db) throw new Error('Firebase Admin SDK is required for server-side legal corpus access.');
  try {
    const snap = await db.collection(collectionPath).get();
    return snap.docs.map((d) => {
      const fields: Record<string, FirestoreRestValue> = {};
      for (const [key, raw] of Object.entries(d.data())) {
        const converted = toRestValue(raw);
        if (converted) fields[key] = converted;
      }
      return {
        name: `${collectionPath}/${d.id}`,
        fields,
        createTime: d.createTime?.toDate().toISOString(),
        updateTime: d.updateTime?.toDate().toISOString(),
      };
    });
  } catch (err) {
    console.error(
      `Admin read of ${collectionPath} failed:`,
      err instanceof Error ? err.message : String(err),
    );
    throw new Error('Не удалось прочитать законодательную базу через серверное хранилище.');
  }
}

async function listFirestoreDocumentsPaginated(
  idToken: string,
  collectionPath: string,
  fetchImpl: typeof fetch = fetch,
): Promise<FirestoreRestDocument[]> {
  void idToken;
  void fetchImpl;
  return listFirestoreDocumentsViaAdmin(collectionPath).then((docs) => {
    if (!docs) throw new Error('Firebase Admin SDK is required for legal corpus access.');
    return docs;
  });
}

async function listFirestoreDocumentsViaRest(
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
      const compactText = text.replace(/\s+/g, ' ').trim().slice(0, 240);
      if (res.status === 403) {
        console.warn(`Firestore read ${collectionPath} denied (403): ${compactText}`);
        throw new FirestorePermissionError(
          'Нет доступа к базе законов этой палаты (403). Обратитесь к владельцу: проверьте права заявки и правила Firestore.',
        );
      }
      throw new Error(`Firestore read ${collectionPath} failed (${res.status}): ${compactText}`);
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
    if (existing) existing.dirty = true;
    chamberActsGeneration.set(chamberId, (chamberActsGeneration.get(chamberId) || 0) + 1);
    chamberActsInFlight.delete(chamberId);
    return;
  }

  const chamberIds = new Set([...chamberActsCache.keys(), ...chamberActsInFlight.keys()]);
  for (const id of chamberIds) {
    chamberActsGeneration.set(id, (chamberActsGeneration.get(id) || 0) + 1);
  }
  chamberActsCache.clear();
  chamberActsInFlight.clear();
}

export function getChamberActsCacheEntry(chamberId: string): CachedChamberEntry | undefined {
  return chamberActsCache.get(chamberId);
}

export async function getChamberActsCached(
  chamberId: string,
  idToken: string,
  deps: ActsCacheDeps = {},
): Promise<LawAct[]> {
  if (!chamberId || !/^[a-zA-Z0-9_-]{1,128}$/.test(chamberId)) return [];

  const now = deps.now || Date.now;
  const currentMs = now();
  const cached = chamberActsCache.get(chamberId);
  if (cached && !cached.dirty && currentMs - cached.fetchedAtMs < CHAMBER_ACTS_CACHE_TTL_MS) {
    return cached.acts;
  }

  const pending = chamberActsInFlight.get(chamberId);
  if (pending) return pending;

  const generation = chamberActsGeneration.get(chamberId) || 0;
  const listActs = deps.listActDocs ||
    ((cId, token) => listFirestoreDocumentsPaginated(token, `chambers/${cId}/acts`));
  const listChunks = deps.listChunkDocs ||
    ((cId, actId, token) => listFirestoreDocumentsPaginated(token, `chambers/${cId}/acts/${actId}/chunks`));

  const refreshPromise = (async (): Promise<LawAct[]> => {
    const actDocs = await listActs(chamberId, idToken);
    const prevById = new Map<string, LawAct>();
    if (cached) for (const act of cached.acts) prevById.set(act.id, act);

    const nextSignatures = new Map<string, string>();
    const loadedActs = await mapWithConcurrency(actDocs, 4, async (actDoc) => {
      const actId = extractDocIdFromName(actDoc.name);
      if (!actId) return null;
      const sig = getActUpdatedAtSignature(actDoc);
      nextSignatures.set(actId, sig);
      const prevSig = cached?.updatedAtSignatures.get(actId);
      const prevAct = prevById.get(actId);
      if (prevAct && prevSig !== undefined && prevSig === sig && sig !== '') return prevAct;

      const fields = actDoc.fields || {};
      const chunkDocs = await listChunks(chamberId, actId, idToken);
      const rawChunks = chunkDocs.map((chunk) => ({
        chunkIndex: Number(chunk.fields?.chunkIndex?.integerValue ?? 0),
        content: String(chunk.fields?.content?.stringValue ?? ''),
      }));
      const fullText = reconstructTextFromChunks(rawChunks);
      const articles = parseLegislationText(fullText);
      const hLevel = Number(fields.hierarchyLevel?.integerValue ?? 3);
      const hierarchyLevel = (hLevel >= 1 && hLevel <= 8 ? hLevel : 3) as HierarchyLevel;
      const statusRaw = String(fields.editionStatus?.stringValue ?? 'unverified');
      const editionStatus: EditionStatus = statusRaw === 'active' || statusRaw === 'archived' ? statusRaw : 'unverified';

      return {
        id: actId, chamberId,
        title: String(fields.title?.stringValue || 'Без названия'),
        shortCode: String(fields.shortCode?.stringValue || 'НПА'),
        hierarchyLevel,
        editionDate: String(fields.editionDate?.stringValue || 'Не указана'),
        effectiveFrom: String(fields.effectiveFrom?.stringValue || '') || undefined,
        effectiveTo: String(fields.effectiveTo?.stringValue || '') || undefined,
        effectiveSource: String(fields.effectiveSource?.stringValue || '') || undefined,
        editionStatus,
        articleCount: articles.length,
        charCount: fullText.length,
        chunkCount: Number(fields.chunkCount?.integerValue ?? rawChunks.length) || 1,
        fullText, articles,
        authorId: String(fields.authorId?.stringValue || ''),
        createdAtMs: parseTimestampToMs(fields.createdAt?.timestampValue || actDoc.createTime),
        updatedAtMs: parseTimestampToMs(sig),
      } satisfies LawAct;
    });

    const nextActs = loadedActs.filter((act): act is LawAct => act !== null);
    nextActs.sort((a, b) => a.hierarchyLevel !== b.hierarchyLevel
      ? a.hierarchyLevel - b.hierarchyLevel
      : a.id.localeCompare(b.id));

    if ((chamberActsGeneration.get(chamberId) || 0) === generation) {
      chamberActsCache.set(chamberId, { acts: nextActs, updatedAtSignatures: nextSignatures, fetchedAtMs: now(), dirty: false });
    }
    return nextActs;
  })();

  chamberActsInFlight.set(chamberId, refreshPromise);
  try {
    return await refreshPromise;
  } finally {
    if (chamberActsInFlight.get(chamberId) === refreshPromise) chamberActsInFlight.delete(chamberId);
  }
}
