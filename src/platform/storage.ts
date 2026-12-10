export interface PlatformStorageAdapter {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

const webStorageAdapter: PlatformStorageAdapter = {
  async getItem(key) {
    try { return globalThis.localStorage?.getItem(key) ?? null; } catch { return null; }
  },
  async setItem(key, value) {
    try {
      if (!globalThis.localStorage) throw new Error('Локальное хранилище недоступно.');
      globalThis.localStorage.setItem(key, value);
    } catch {
      throw new Error('Не удалось сохранить данные сессии устройства.');
    }
  },
  async removeItem(key) {
    try { globalThis.localStorage?.removeItem(key); } catch { /* best-effort cleanup */ }
  },
};

let activeAdapter: PlatformStorageAdapter = webStorageAdapter;

/** Register a platform-specific persistent store before auth initialization. */
export function configurePlatformStorageAdapter(
  adapter: PlatformStorageAdapter,
): () => void {
  const previous = activeAdapter;
  activeAdapter = adapter;
  return () => {
    if (activeAdapter === adapter) activeAdapter = previous;
  };
}

export function platformStorageGet(key: string): Promise<string | null> {
  return activeAdapter.getItem(key);
}

export function platformStorageSet(key: string, value: string): Promise<void> {
  return activeAdapter.setItem(key, value);
}

export function platformStorageRemove(key: string): Promise<void> {
  return activeAdapter.removeItem(key);
}
