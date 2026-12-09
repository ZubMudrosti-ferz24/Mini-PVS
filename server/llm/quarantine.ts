export const RATE_LIMIT_QUARANTINE_MS = 60_000;
export const DAILY_QUOTA_QUARANTINE_MS = 15 * 60_000;

export interface QuarantineEntry {
  untilMs: number;
  reason: string;
  isDaily: boolean;
}

const quarantineMap = new Map<string, QuarantineEntry>();

export function isQuarantined(key: string, nowMs: number = Date.now()): boolean {
  const entry = quarantineMap.get(key);
  if (!entry) return false;
  if (nowMs >= entry.untilMs) {
    quarantineMap.delete(key);
    return false;
  }
  return true;
}

export function getQuarantineEntry(
  key: string,
  nowMs: number = Date.now(),
): QuarantineEntry | null {
  if (!isQuarantined(key, nowMs)) return null;
  return quarantineMap.get(key) || null;
}

export function markQuarantined(
  key: string,
  options: { isDaily?: boolean; reason: string; nowMs?: number },
): QuarantineEntry {
  const now = options.nowMs ?? Date.now();
  const duration = options.isDaily
    ? DAILY_QUOTA_QUARANTINE_MS
    : RATE_LIMIT_QUARANTINE_MS;
  const entry: QuarantineEntry = {
    untilMs: now + duration,
    reason: options.reason,
    isDaily: Boolean(options.isDaily),
  };
  quarantineMap.set(key, entry);
  return entry;
}

export function clearQuarantine(key?: string): void {
  if (key) {
    quarantineMap.delete(key);
  } else {
    quarantineMap.clear();
  }
}
