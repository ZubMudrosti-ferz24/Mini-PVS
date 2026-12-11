const DB_NAME = 'mini-pvs-offline-v1';
const DB_VERSION = 1;
const ACCESS_STORE = 'access';
const SNAPSHOT_STORE = 'snapshots';
export const OFFLINE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export type OfflineSnapshotKind = 'acts' | 'cases' | 'charter' | 'chamber';

interface AccessRecord {
  uid: string;
  lastVerifiedAt: number;
}

interface SnapshotRecord {
  key: string;
  uid: string;
  chamberId: string;
  kind: OfflineSnapshotKind;
  value: unknown;
  savedAt: number;
}

let databasePromise: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('Локальное хранилище недоступно в этом браузере.'));
  }
  if (databasePromise) return databasePromise;

  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(ACCESS_STORE)) {
        db.createObjectStore(ACCESS_STORE, { keyPath: 'uid' });
      }
      if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) {
        db.createObjectStore(SNAPSHOT_STORE, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => {
        request.result.close();
        databasePromise = null;
      };
      resolve(request.result);
    };
    request.onerror = () => {
      databasePromise = null;
      reject(request.error || new Error('Не удалось открыть локальное хранилище.'));
    };
    request.onblocked = () => {
      databasePromise = null;
      reject(new Error('Локальное хранилище занято другой вкладкой.'));
    };
  });
  return databasePromise;
}

function runTransaction<T>(
  storeName: string,
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDatabase().then((db) => new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(storeName, mode);
    const request = operation(transaction.objectStore(storeName));
    let result: T;
    request.onsuccess = () => { result = request.result; };
    request.onerror = () => reject(request.error || new Error('Ошибка локального хранилища.'));
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(transaction.error || new Error('Ошибка локального хранилища.'));
    transaction.onabort = () => reject(transaction.error || new Error('Операция локального хранилища отменена.'));
  }));
}

export function isOfflineVerificationValid(
  lastVerifiedAt: number,
  now = Date.now(),
): boolean {
  return Number.isFinite(lastVerifiedAt)
    && lastVerifiedAt > 0
    && now >= lastVerifiedAt
    && now - lastVerifiedAt <= OFFLINE_CACHE_TTL_MS;
}

export function isOfflineSnapshotAvailable(
  lastVerifiedAt: number,
  savedAt: number,
  now = Date.now(),
): boolean {
  return isOfflineVerificationValid(lastVerifiedAt, now)
    && Number.isFinite(savedAt)
    && savedAt > 0
    && savedAt <= now;
}

export async function markOfflineAccessVerified(uid: string, verifiedAt = Date.now()): Promise<void> {
  if (!uid || !Number.isFinite(verifiedAt)) return;
  await runTransaction(ACCESS_STORE, 'readwrite', (store) =>
    store.put({ uid, lastVerifiedAt: verifiedAt } satisfies AccessRecord),
  );
}

export async function getOfflineAccessVerification(uid: string): Promise<number | null> {
  if (!uid) return null;
  const record = await runTransaction(ACCESS_STORE, 'readonly', (store) =>
    store.get(uid) as IDBRequest<AccessRecord | undefined>,
  );
  return record && Number.isFinite(record.lastVerifiedAt) ? record.lastVerifiedAt : null;
}

function snapshotKey(uid: string, chamberId: string, kind: OfflineSnapshotKind): string {
  return [uid, chamberId, kind].map((part) => encodeURIComponent(part)).join(':');
}

export async function saveOfflineSnapshot<T>(
  uid: string,
  chamberId: string,
  kind: OfflineSnapshotKind,
  value: T,
): Promise<void> {
  if (!uid || !chamberId) return;
  const record: SnapshotRecord = {
    key: snapshotKey(uid, chamberId, kind),
    uid,
    chamberId,
    kind,
    value,
    savedAt: Date.now(),
  };
  await runTransaction(SNAPSHOT_STORE, 'readwrite', (store) => store.put(record));
}

export async function readOfflineSnapshot<T>(
  uid: string,
  chamberId: string,
  kind: OfflineSnapshotKind,
): Promise<T | null> {
  if (!uid || !chamberId) return null;
  const verifiedAt = await getOfflineAccessVerification(uid);
  if (verifiedAt === null || !isOfflineVerificationValid(verifiedAt)) {
    await clearOfflineUserData(uid).catch(() => undefined);
    return null;
  }
  const record = await runTransaction(SNAPSHOT_STORE, 'readonly', (store) =>
    store.get(snapshotKey(uid, chamberId, kind)) as IDBRequest<SnapshotRecord | undefined>,
  );
  if (!record || !isOfflineSnapshotAvailable(verifiedAt, record.savedAt)) return null;
  return record.value as T;
}

export async function clearOfflineUserData(uid: string): Promise<void> {
  if (!uid) return;
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction([ACCESS_STORE, SNAPSHOT_STORE], 'readwrite');
    transaction.objectStore(ACCESS_STORE).delete(uid);
    const snapshots = transaction.objectStore(SNAPSHOT_STORE);
    const request = snapshots.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      if ((cursor.value as SnapshotRecord).uid === uid) cursor.delete();
      cursor.continue();
    };
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error('Не удалось очистить локальные данные.'));
    transaction.onabort = () => reject(transaction.error || new Error('Очистка локальных данных отменена.'));
  });
}
