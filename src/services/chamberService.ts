import type { User } from 'firebase/auth';
import { authenticatedApiFetch, clearStoredSession, ensureDeviceSession } from './sessionClient';
import { apiFetch } from '../platform/apiTransport';
import { createDefaultCharterConfig } from '../utils/defaultCharter';
import { clearOfflineUserData, getOfflineAccessVerification, isOfflineVerificationValid, readOfflineSnapshot } from './offlineCache';
import type {
  AccessRequestRecord,
  AccessStatus,
  ChamberLlmSettings,
  ChamberRole,
  CharterConfig,
  EditionStatus,
  HierarchyLevel,
  LawAct,
  LegalCaseRecord,
  UserPermissions,
} from '../types/legal';

export interface ChamberSummary {
  id: string;
  title: string;
  serverName: string;
  ownerId: string;
  myRole: ChamberRole;
}

export class AccessBootstrapError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
    this.name = 'AccessBootstrapError';
  }
}

export interface UserAccessSession {
  access: AccessRequestRecord;
  chamber: ChamberSummary | null;
}

export function makeSafeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const time = Date.now().toString(36);
  return `${prefix}_${time}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

export async function resolveUserAccessSession(user: User): Promise<UserAccessSession & { offline?: boolean }> {
  try {
    const idToken = await user.getIdToken();
    const response = await apiFetch('/api/access/bootstrap', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
      cache: 'no-store',
    });
    const responseText = await response.text();
    let payload: {
      access?: AccessRequestRecord;
      chamber?: ChamberSummary | null;
      error?: string;
    } = {};
    try {
      payload = responseText ? JSON.parse(responseText) as typeof payload : {};
    } catch {
      // Preserve a short, non-sensitive response excerpt for diagnostics.
    }
    if (!response.ok || !payload.access) {
      const contentType = response.headers.get('content-type') || 'не указан';
      const serverMessage = typeof payload.error === 'string' && payload.error.trim()
        ? payload.error.trim().slice(0, 240)
        : responseText.trim().slice(0, 240) || 'пустой ответ';
      const diagnostic = [
        'Не удалось проверить статус доступа.',
        'Запрос: POST /api/access/bootstrap',
        `URL: ${response.url || 'неизвестен'}`,
        `HTTP: ${response.status} ${response.statusText}`,
        `Content-Type: ${contentType}`,
        `Ответ сервера: ${serverMessage}`,
      ].join(' | ');
      // A reachable browser can still receive a temporary 5xx/overload response
      // while the hosted API is waking up. Keep retry behavior, but retain details.
      if ([408, 425, 429, 500, 502, 503, 504].includes(response.status)) {
        throw new TypeError(diagnostic);
      }
      throw new AccessBootstrapError(diagnostic, response.status);
    }
    if (payload.access.status !== 'approved') {
      await clearOfflineUserData(user.uid).catch(() => undefined);
    }
    return { access: payload.access, chamber: payload.chamber || null, offline: false };
  } catch (error) {
    const isNetworkFailure = error instanceof TypeError
      || (error instanceof Error && /failed to fetch|network|соединени|offline/i.test(error.message));
    if (!isNetworkFailure) throw error;
    const cached = await readOfflineSnapshot<{ access: AccessRequestRecord; chamber: ChamberSummary }>(
      user.uid, 'bootstrap', 'chamber',
    ).catch(() => null);
    if (cached?.access?.status === 'approved' && cached.chamber?.id) {
      const verifiedAt = await getOfflineAccessVerification(user.uid).catch(() => null);
      if (verifiedAt !== null && isOfflineVerificationValid(verifiedAt)) {
        return { access: cached.access, chamber: cached.chamber, offline: true };
      }
    }
    throw error;
  }
}

export function shouldRevokeOfflineGrantFromAccessPoll(status: number, pollingWithSession: boolean): boolean {
  return pollingWithSession && (status === 401 || status === 403);
}

export function subscribeMyAccessRequest(
  user: User,
  initialStatus: AccessStatus,
  onUpdate: (record: AccessRequestRecord) => void,
  onError?: (err: Error) => void,
): () => void {
  let stopped = false;
  let pollingWithSession = initialStatus === 'approved';
  let pollInFlight = false;

  const poll = async () => {
    if (stopped || pollInFlight) return;
    pollInFlight = true;
    try {
      const idToken = pollingWithSession ? '' : await user.getIdToken();
      const response = pollingWithSession
        ? await authenticatedApiFetch('/api/access-request/me', { method: 'GET', cache: 'no-store' })
        : await apiFetch('/api/access/status', {
            method: 'GET',
            headers: { Authorization: `Bearer ${idToken}` },
            cache: 'no-store',
          });
      const payload = await response.json().catch(() => ({})) as {
        access?: AccessRequestRecord;
        error?: string;
      };
      if (!response.ok || !payload.access) {
        if (shouldRevokeOfflineGrantFromAccessPoll(response.status, pollingWithSession)) {
          // A 401 means the device session is no longer valid; a 403 means
          // access is no longer approved. Neither can retain an offline grant.
          await clearStoredSession(user.uid).catch(() => undefined);
          await clearOfflineUserData(user.uid).catch(() => undefined);
          const { signOutFromPlatform } = await import('../platform/platformAuth');
          await signOutFromPlatform().catch(() => undefined);
        }
        throw new Error(payload.error || 'Не удалось проверить статус доступа.');
      }
      if (stopped) return;
      if (!pollingWithSession && payload.access.status === 'approved') {
        await ensureDeviceSession(user);
        if (stopped) return;
        pollingWithSession = true;
      }
      onUpdate(payload.access);
    } catch (error) {
      if (!stopped && onError) {
        onError(error instanceof Error ? error : new Error('Ошибка проверки доступа.'));
      }
    } finally {
      pollInFlight = false;
    }
  };

  void poll();
  const timer = window.setInterval(() => { void poll(); }, 12_000);
  return () => {
    stopped = true;
    window.clearInterval(timer);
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
  if (!response.ok) {
    throw new Error(payload.error || `Не удалось загрузить архив (HTTP ${response.status}).`);
  }
  // Never turn an unexpected server response into a seemingly valid empty archive.
  // This makes API/version/route mismatches visible instead of hiding them as "no records".
  if (!Array.isArray(payload.cases)) {
    const contentType = response.headers.get('content-type') || 'не указан';
    throw new Error(`Сервер вернул некорректный ответ архива: отсутствует список cases (HTTP ${response.status}, Content-Type: ${contentType}).`);
  }
  return payload.cases;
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
