import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { signOutFromPlatform } from './platform/platformAuth';
import { isNetworkOnline, setApiReachable } from './platform/nativeLifecycle';
import { authPersistenceReady } from './firebase';
import { getNativePlatform } from './platform/nativeBridge';
import { restoreServerAuth, subscribeServerAuth } from './platform/serverAuth';
import { signInWithGoogle } from './platform/googleSignIn';
import { authenticatedApiFetch, clearStoredSession, ensureDeviceSession, revokeCurrentDeviceSession } from './services/sessionClient';
import {
  AccessBootstrapError,
  deleteAccessRequestRecord,
  deleteChamberAct,
  deleteChamberCase,
  fetchChamberActs,
  fetchChamberById,
  fetchChamberCases,
  fetchChamberCharter,
  fetchChamberLlmSettings,
  isChamberActsLoadedViaClientFallback,
  resolveUserAccessSession,
  saveChamberAct,
  saveChamberCase,
  saveChamberCharter,
  saveChamberLlmSettings,
  subscribeAllAccessRequests,
  subscribeMyAccessRequest,
  updateAccessRequestPermissions,
  type ChamberSummary,
} from './services/chamberService';
import type {
  AccessRequestRecord,
  AccessStatus,
  AnalysisMode,
  CharterConfig,
  EditionStatus,
  HierarchyLevel,
  LawAct,
  LegalCaseRecord,
  MatchedArticleRef,
  ThemeMode,
  UsageSummaryResponse,
  UserPermissions,
} from './types/legal';
import { createDefaultCharterConfig } from './utils/defaultCharter';
import { clearOfflineUserData, getOfflineAccessVerification, isOfflineVerificationValid, markOfflineAccessVerified, readOfflineSnapshot, saveOfflineSnapshot } from './services/offlineCache';
import {
  canReadCharterConfig,
  canReadLawsCorpus,
  createEmptyPermissions,
  hasEffectivePermission,
  isPrimaryOwnerEmail,
} from './utils/permissions';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AuthGate } from './components/AuthGate';
import { TopBar, type NavTab } from './components/TopBar';
import { LegalWorkbench } from './components/LegalWorkbench';
import { LegislationRegistry } from './components/LegislationRegistry';
import { CaseArchive } from './components/CaseArchive';
import { RulesCharterView } from './components/RulesCharterView';
import { AccessManagementModal } from './components/AccessManagementModal';
import { DeviceManagementModal } from './components/DeviceManagementModal';
import { DeveloperConsole } from './components/DeveloperConsole';
import { SettingsPanel } from './components/SettingsPanel';
import { diagnosticLog } from './platform/diagnostics';

function getSignInErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string' && error.trim()) return error;
  if (error && typeof error === 'object') {
    const candidate = error as { message?: unknown; error?: unknown; code?: unknown };
    if (typeof candidate.message === 'string' && candidate.message.trim()) return candidate.message;
    if (typeof candidate.error === 'string' && candidate.error.trim()) return candidate.error;
    if (typeof candidate.code === 'string' && candidate.code.trim()) return candidate.code;
    try {
      return JSON.stringify(error);
    } catch {
      // Fall through to the generic message.
    }
  }
  return 'Неизвестная ошибка. Проверьте подключение и повторите попытку.';
}

function isTransientConnectionError(error: unknown): boolean {
  const candidate = error as { code?: unknown; message?: unknown } | null;
  const code = typeof candidate?.code === 'string' ? candidate.code.toLowerCase() : '';
  const message = error instanceof Error ? error.message.toLowerCase() : String(candidate?.message || '').toLowerCase();
  return [
    'unavailable',
    'deadline-exceeded',
    'network-request-failed',
    'auth/network-request-failed',
  ].includes(code) || /failed to fetch|network error|network request failed|connection|соединени|временно недоступ|502|503|504/i.test(message);
}

const THEME_STORAGE_KEY = 'vs_orlando_theme_v1';

function getInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark' || saved === 'ocean' || saved === 'violet') return saved;
  } catch {
    // ignore storage errors
  }
  return 'dark';
}

function AppContent() {
  const [activeTab, setActiveTab] = useState<NavTab>('workbench');
  const [theme, setTheme] = useState<ThemeMode>(() => getInitialTheme());
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [accessLoading, setAccessLoading] = useState(false);
  const [accessRecord, setAccessRecord] = useState<AccessRequestRecord | null>(null);
  const [chamber, setChamber] = useState<ChamberSummary | null>(null);
  const chamberRef = useRef<ChamberSummary | null>(null);
  const actsLoadedForChamberRef = useRef<string | null>(null);
  const casesLoadedForChamberRef = useRef<string | null>(null);
  const charterLoadedForChamberRef = useRef<string | null>(null);
  const settingsLoadedForChamberRef = useRef<string | null>(null);
  chamberRef.current = chamber;
  const [syncLoading, setSyncLoading] = useState(false);
  const [authError, setAuthError] = useState('');
  const [serviceRecovering, setServiceRecovering] = useState(false);
  const [offlineMode, setOfflineMode] = useState(false);
  const [accessModalOpen, setAccessModalOpen] = useState(false);
  const [deviceModalOpen, setDeviceModalOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [allAccessRequests, setAllAccessRequests] = useState<AccessRequestRecord[]>([]);
  const [acts, setActs] = useState<LawAct[]>([]);
  const [actsFallbackMode, setActsFallbackMode] = useState<boolean>(false);
  const [cases, setCases] = useState<LegalCaseRecord[]>([]);
  const [charter, setCharter] = useState<CharterConfig>(() => createDefaultCharterConfig());
  const [allowExternalAi, setAllowExternalAi] = useState<boolean>(false);
  const [selectedCase, setSelectedCase] = useState<LegalCaseRecord | null>(null);
  const [usageSummary, setUsageSummary] = useState<UsageSummaryResponse | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    if (theme === 'light') root.classList.remove('dark');
    else root.classList.add('dark');
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;

    void authPersistenceReady
      .then(async () => {
        if (cancelled) return;
        if (getNativePlatform() === 'windows') {
          const currentUser = await restoreServerAuth();
          if (cancelled) return;
          setUser(currentUser);
          setAuthReady(true);
          unsubscribe = subscribeServerAuth((nextUser) => setUser(nextUser));
          return;
        }
        unsubscribe = onAuthStateChanged((await import('./firebase')).auth, (currentUser) => {
          setUser(currentUser);
          setAuthReady(true);
        });
      })
      .catch((error) => {
        if (cancelled) return;
        setAuthError(error instanceof Error ? error.message : 'Не удалось восстановить авторизацию.');
        setAuthReady(true);
      });

    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);

  const loadSession = useCallback(async (currentUser: User) => {
    setAccessLoading(true);
    setAuthError('');
    try {
      const session = await resolveUserAccessSession(currentUser);
      if (session.access.status !== 'approved' || !session.chamber) {
        // A confirmed non-approved state invalidates every offline grant and snapshot.
        await clearOfflineUserData(currentUser.uid).catch(() => undefined);
      }
      if (session.access.status === 'approved' && !session.offline) {
        await ensureDeviceSession(currentUser);
        if (session.chamber) {
          await markOfflineAccessVerified(currentUser.uid).catch(() => undefined);
          await saveOfflineSnapshot(currentUser.uid, 'bootstrap', 'chamber', {
            access: session.access,
            chamber: session.chamber,
          }).catch(() => undefined);
        }
      }
      setAccessRecord(session.access);
      setChamber(session.chamber);
      setOfflineMode(session.offline === true);
      setServiceRecovering(false);
    } catch (err) {
      if (err instanceof AccessBootstrapError && err.status === 401) {
        // A revoked Firebase refresh token can survive while the app was closed.
        // Reset local credentials so the user can authenticate again after re-approval.
        await clearStoredSession(currentUser.uid).catch(() => undefined);
        await clearOfflineUserData(currentUser.uid).catch(() => undefined);
        await signOutFromPlatform().catch(() => undefined);
        setAccessRecord(null);
        setChamber(null);
        setOfflineMode(false);
        setServiceRecovering(false);
        setAuthError('');
        return;
      }
      if (isTransientConnectionError(err)) {
        setApiReachable(false);
        setOfflineMode(false);
        setServiceRecovering(true);
        setAuthError(err instanceof Error ? err.message : 'Сетевая ошибка при проверке доступа.');
      } else {
        await clearOfflineUserData(currentUser.uid).catch(() => undefined);
        setServiceRecovering(false);
        setOfflineMode(false);
        setAuthError(
          err instanceof Error
            ? err.message
            : 'Не удалось проверить статус доступа.',
        );
        setAccessRecord(null);
        setChamber(null);
      }
    } finally {
      setAccessLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!serviceRecovering || !user || accessLoading) return;
    const retryTimer = window.setTimeout(() => {
      void loadSession(user);
    }, 7000);
    return () => window.clearTimeout(retryTimer);
  }, [serviceRecovering, user, accessLoading, loadSession]);

  useEffect(() => {
    if (!user) return;
    const handleOffline = () => {
      void getOfflineAccessVerification(user.uid).then((verifiedAt) => {
        if (isNetworkOnline()) return;
        if (verifiedAt !== null && isOfflineVerificationValid(verifiedAt)) {
          setOfflineMode(true);
          setServiceRecovering(false);
        } else {
          setServiceRecovering(true);
        }
      }).catch(() => {
        if (!isNetworkOnline()) setServiceRecovering(true);
      });
    };
    const handleOnline = () => {
      if (!isNetworkOnline()) {
        handleOffline();
        return;
      }
      setOfflineMode(false);
      void loadSession(user);
    };
    const handleForeground = () => {
      if (!isNetworkOnline()) {
        handleOffline();
      } else if (serviceRecovering) {
        void loadSession(user);
      }
    };
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    window.addEventListener('focus', handleForeground);
    if (!isNetworkOnline()) handleOffline();
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('focus', handleForeground);
    };
  }, [user, loadSession, serviceRecovering]);

  useEffect(() => {
    if (!offlineMode || !user) return;
    let cancelled = false;
    let expiryTimer = 0;
    void getOfflineAccessVerification(user.uid).then((verifiedAt) => {
      if (cancelled) return;
      if (verifiedAt === null || !isOfflineVerificationValid(verifiedAt)) {
        setOfflineMode(false);
        setServiceRecovering(true);
        void clearOfflineUserData(user.uid);
        return;
      }
      const remaining = Math.max(0, verifiedAt + 24 * 60 * 60 * 1000 - Date.now());
      expiryTimer = window.setTimeout(() => {
        setOfflineMode(false);
        setServiceRecovering(true);
        setActs([]);
        setCases([]);
        setCharter(createDefaultCharterConfig());
        actsLoadedForChamberRef.current = null;
        casesLoadedForChamberRef.current = null;
        charterLoadedForChamberRef.current = null;
        void clearOfflineUserData(user.uid);
      }, remaining);
    }).catch(() => {
      setOfflineMode(false);
      setServiceRecovering(true);
    });
    return () => {
      cancelled = true;
      if (expiryTimer) window.clearTimeout(expiryTimer);
    };
  }, [offlineMode, user]);

  // Resolve user access when auth state changes
  useEffect(() => {
    if (!authReady) return;

    if (!user) {
      setAccessRecord(null);
      setChamber(null);
      setOfflineMode(false);
      setAllAccessRequests([]);
      setActs([]);
      setActsFallbackMode(false);
      setCases([]);
      actsLoadedForChamberRef.current = null;
      casesLoadedForChamberRef.current = null;
      charterLoadedForChamberRef.current = null;
      settingsLoadedForChamberRef.current = null;
      setCharter(createDefaultCharterConfig());
      setAllowExternalAi(false);
      setSelectedCase(null);
      setAccessModalOpen(false);
      setAccessLoading(false);
      return;
    }

    void loadSession(user);
  }, [authReady, user, loadSession]);

  // Real-time watch of non-owner's own access request (instant unlock on approval / instant lock on revoke)
  useEffect(() => {
    if (!authReady || !user || !accessRecord || offlineMode) return;
    if (isPrimaryOwnerEmail(user.email)) return;

    const unsub = subscribeMyAccessRequest(
      user,
      accessRecord.status,
      (updated) => {
        setAccessRecord(updated);
        if (updated.status === 'approved' && updated.chamberId) {
          const currentChamber = chamberRef.current;
          if (currentChamber?.id === updated.chamberId) {
            const myRole = updated.permissions.fullOwner
              ? 'owner'
              : updated.permissions.editLaws
              ? 'editor'
              : 'analyst';
            if (currentChamber.myRole !== myRole) {
              setChamber({ ...currentChamber, myRole });
            }
          } else {
            void fetchChamberById(updated.chamberId, updated.permissions).then((loaded) => {
              if (loaded) setChamber(loaded);
            });
          }
        } else {
          // Realtime revocation must invalidate the offline grant as well as the visible UI.
          void clearOfflineUserData(user.uid).catch(() => undefined);
          setOfflineMode(false);
          setServiceRecovering(false);
          setChamber(null);
          setActs([]);
          setCases([]);
          actsLoadedForChamberRef.current = null;
          casesLoadedForChamberRef.current = null;
          charterLoadedForChamberRef.current = null;
          settingsLoadedForChamberRef.current = null;
          setSelectedCase(null);
          setAccessModalOpen(false);
        }
      },
      (err) => {
        setAuthError(err.message);
      },
    );

    return unsub;
  }, [authReady, user, accessRecord?.uid, accessRecord?.status, offlineMode]);

  const permissions = useMemo<UserPermissions>(
    () => accessRecord?.permissions || createEmptyPermissions(),
    [accessRecord],
  );
  const canLoadLawsCorpus = canReadLawsCorpus(permissions);

  const isApprovedPortal = Boolean(user && accessRecord?.status === 'approved' && chamber);

  // Neutral HTML title until user is verified and approved
  useEffect(() => {
    if (isApprovedPortal) {
      document.title = 'Аналитик ВС · San Andreas (Orlando)';
    } else {
      document.title = 'Рабочий портал';
    }
  }, [isApprovedPortal]);

  const canAnalyze = hasEffectivePermission(permissions, 'analyze');
  const canViewLaws = hasEffectivePermission(permissions, 'viewLaws');
  const canEditLaws = hasEffectivePermission(permissions, 'editLaws');
  const canViewArchive = hasEffectivePermission(permissions, 'viewArchive');
  const canEditArchive = hasEffectivePermission(permissions, 'editArchive');
  const canViewCharter = hasEffectivePermission(permissions, 'viewCharter');
  const canEditCharter = hasEffectivePermission(permissions, 'editCharter');
  const canManageAccess = hasEffectivePermission(permissions, 'manageAccess');
  const isOwner = Boolean(
    user && (isPrimaryOwnerEmail(user.email) || permissions.fullOwner),
  );

  const refreshUsage = useCallback(async () => {
    if (!user || !isApprovedPortal || offlineMode) return;
    setUsageLoading(true);
    try {
      const res = await authenticatedApiFetch('/api/usage');
      if (res.ok) {
        const data = (await res.json()) as UsageSummaryResponse;
        setUsageSummary(data);
      }
    } catch {
      // Non-blocking background usage poll
    } finally {
      setUsageLoading(false);
    }
  }, [user, isApprovedPortal, offlineMode]);

  useEffect(() => {
    if (offlineMode) return;
    if (!isApprovedPortal) {
      setUsageSummary(null);
      return;
    }
    void refreshUsage();
    const timer = window.setInterval(() => {
      void refreshUsage();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [isApprovedPortal, refreshUsage, offlineMode]);

  const availableTabs = useMemo<NavTab[]>(() => {
    const tabs: NavTab[] = [];
    if (canAnalyze) tabs.push('workbench');
    if (canViewLaws) tabs.push('laws');
    if (canViewArchive) tabs.push('archive');
    if (canViewCharter) tabs.push('rules');
    return tabs;
  }, [canAnalyze, canViewLaws, canViewArchive, canViewCharter]);

  useEffect(() => {
    if (availableTabs.length > 0 && !availableTabs.includes(activeTab)) {
      setActiveTab(availableTabs[0]);
    }
  }, [availableTabs, activeTab]);

  // Load the law corpus once per chamber. Mark it loaded only after a successful response:
  // an interrupted request must never leave the UI believing an empty corpus is ready.
  useEffect(() => {
    if (!isApprovedPortal || !chamber) return;

    if (!canLoadLawsCorpus) {
      actsLoadedForChamberRef.current = null;
      setActs([]);
      setActsFallbackMode(false);
      setSyncLoading(false);
      return;
    }
    if (actsLoadedForChamberRef.current === chamber.id) return;

    let cancelled = false;
    setActs([]);
    setActsFallbackMode(false);
    setSyncLoading(true);

    void (async () => {
      const idToken = await user?.getIdToken();
      if (!idToken) throw new Error('Сессия авторизации истекла. Войдите повторно.');
      return fetchChamberActs(chamber.id, idToken);
    })()
      .then(async (loadedActs) => {
        if (cancelled) return;
        setActs(loadedActs);
        setActsFallbackMode(isChamberActsLoadedViaClientFallback(chamber.id));
        actsLoadedForChamberRef.current = chamber.id;
        if (!offlineMode && user) await saveOfflineSnapshot(user.uid, chamber.id, 'acts', loadedActs).catch(() => undefined);
      })
      .catch(async (err) => {
        if (cancelled) return;
        if (offlineMode && user) {
          const cached = await readOfflineSnapshot<LawAct[]>(user.uid, chamber.id, 'acts').catch(() => null);
          if (cached) {
            setActs(cached);
            actsLoadedForChamberRef.current = chamber.id;
            setAuthError('');
            return;
          }
        }
        actsLoadedForChamberRef.current = null;
        setAuthError(err instanceof Error ? err.message : 'Не удалось загрузить законодательную базу.');
      })
      .finally(() => {
        if (!cancelled) setSyncLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isApprovedPortal, chamber?.id, canLoadLawsCorpus, offlineMode, user]);

  // Load case archive only when the user opens it.
  useEffect(() => {
    if (!isApprovedPortal || !chamber || activeTab !== 'archive' || !canViewArchive) return;
    if (casesLoadedForChamberRef.current === chamber.id) return;

    let cancelled = false;
    casesLoadedForChamberRef.current = chamber.id;
    void fetchChamberCases(chamber.id)
      .then(async (loadedCases) => {
        if (cancelled) return;
        setCases(loadedCases);
        if (!offlineMode && user) await saveOfflineSnapshot(user.uid, chamber.id, 'cases', loadedCases).catch(() => undefined);
      })
      .catch(async (err) => {
        if (offlineMode && user) {
          const cached = await readOfflineSnapshot<LegalCaseRecord[]>(user.uid, chamber.id, 'cases').catch(() => null);
          if (cached && !cancelled) {
            setCases(cached);
            return;
          }
        }
        casesLoadedForChamberRef.current = null;
        if (!cancelled) setAuthError(err instanceof Error ? err.message : 'Не удалось загрузить архив дел.');
      });

    return () => {
      cancelled = true;
    };
  }, [isApprovedPortal, chamber?.id, activeTab, canViewArchive, offlineMode, user]);

  // Load charter only when its tab is opened.
  useEffect(() => {
    if (!isApprovedPortal || !chamber || activeTab !== 'rules' || !canReadCharterConfig(permissions)) return;
    if (charterLoadedForChamberRef.current === chamber.id) return;

    let cancelled = false;
    charterLoadedForChamberRef.current = chamber.id;
    void fetchChamberCharter(chamber.id)
      .then(async (loadedCharter) => {
        if (cancelled) return;
        setCharter(loadedCharter);
        if (!offlineMode && user) await saveOfflineSnapshot(user.uid, chamber.id, 'charter', loadedCharter).catch(() => undefined);
      })
      .catch(async (err) => {
        if (offlineMode && user) {
          const cached = await readOfflineSnapshot<CharterConfig>(user.uid, chamber.id, 'charter').catch(() => null);
          if (cached && !cancelled) {
            setCharter(cached);
            return;
          }
        }
        charterLoadedForChamberRef.current = null;
        if (!cancelled) setAuthError(err instanceof Error ? err.message : 'Не удалось загрузить устав.');
      });

    return () => {
      cancelled = true;
    };
  }, [isApprovedPortal, chamber?.id, activeTab, permissions, offlineMode, user]);

  // Load external AI settings only when the access/settings modal is opened.
  useEffect(() => {
    if (!isApprovedPortal || !chamber || !accessModalOpen) return;
    if (settingsLoadedForChamberRef.current === chamber.id) return;

    let cancelled = false;
    settingsLoadedForChamberRef.current = chamber.id;
    void fetchChamberLlmSettings(chamber.id)
      .then((settings) => {
        if (!cancelled) setAllowExternalAi(settings.allowExternalAi);
      })
      .catch(() => {
        settingsLoadedForChamberRef.current = null;
        if (!cancelled) setAllowExternalAi(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isApprovedPortal, chamber?.id, accessModalOpen]);

  // Subscribe to access requests only while the owner / access manager has the modal open.
  useEffect(() => {
    if (!isApprovedPortal || !canManageAccess || !accessModalOpen) {
      if (!accessModalOpen) setAllAccessRequests([]);
      return;
    }

    const unsub = subscribeAllAccessRequests(
      (rows) => setAllAccessRequests(rows),
      (err) => setAuthError(err.message),
    );
    return unsub;
  }, [isApprovedPortal, canManageAccess, accessModalOpen, chamber?.id]);

  const handleSignIn = useCallback(async () => {
    setAuthError('');
    diagnosticLog('INFO', 'auth', 'Пользователь начал вход Google');
    try {
      await signInWithGoogle();
      diagnosticLog('INFO', 'auth', 'Вход Google и Firebase завершён успешно');
    } catch (err) {
      diagnosticLog('ERROR', 'auth', 'Ошибка входа Google', err);
      setAuthError(`Ошибка входа: ${getSignInErrorMessage(err)}`);
    }
  }, []);

  const handleSignOut = useCallback(async () => {
    setAuthError('');
    if (user) {
      try { await revokeCurrentDeviceSession(user); } catch { /* Local sign-out still clears access state. */ }
      await clearOfflineUserData(user.uid).catch(() => undefined);
    }
    await signOutFromPlatform();
    setAccessModalOpen(false);
    setDeviceModalOpen(false);
  }, []);

  const handleGlobalSignOut = useCallback(async () => {
    if (user) {
      await clearStoredSession(user.uid).catch(() => undefined);
      await clearOfflineUserData(user.uid).catch(() => undefined);
    }
    await signOutFromPlatform();
    setAccessModalOpen(false);
    setDeviceModalOpen(false);
  }, [user]);

  const handleRefreshStatus = useCallback(async () => {
    if (!user) return;
    await loadSession(user);
  }, [user, loadSession]);

  const notifyActsCacheInvalidated = useCallback(async (chamberId: string) => {
    try {
      await authenticatedApiFetch('/api/chambers/invalidate-cache', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chamberId }),
      });
    } catch {
      // Cache still refreshes automatically within TTL
    }
  }, []);

  const handleSaveAct = useCallback(
    async (input: {
      id?: string;
      title: string;
      shortCode: string;
      hierarchyLevel: HierarchyLevel;
      editionDate: string;
      effectiveFrom?: string;
      effectiveTo?: string;
      effectiveSource?: string;
      editionStatus: EditionStatus;
      fullText: string;
    }) => {
      if (!user || !chamber) {
        throw new Error('Нет активного доступа к базе.');
      }
      if (offlineMode) throw new Error('В офлайн-режиме изменения запрещены.');
      const saved = await saveChamberAct(chamber.id, input, user.uid);
      setActs((prev) => {
        const filtered = prev.filter((a) => a.id !== saved.id);
        return [...filtered, saved].sort((a, b) => a.hierarchyLevel - b.hierarchyLevel);
      });
      await notifyActsCacheInvalidated(chamber.id);
    },
    [user, chamber, notifyActsCacheInvalidated, offlineMode],
  );

  const handleDeleteAct = useCallback(
    async (actId: string) => {
      if (!user || !chamber) return;
      if (offlineMode) throw new Error('В офлайн-режиме изменения запрещены.');
      await deleteChamberAct(chamber.id, actId);
      setActs((prev) => prev.filter((a) => a.id !== actId));
      void notifyActsCacheInvalidated(chamber.id);
    },
    [user, chamber, notifyActsCacheInvalidated, offlineMode],
  );

  const handleSaveCase = useCallback(
    async (payload: {
      id?: string;
      title: string;
      mode: AnalysisMode;
      documentType: string;
      inputFacts: string;
      incidentDate?: string;
      outputMarkdown: string;
      citedActs: string[];
      matchedRefs?: MatchedArticleRef[];
    }): Promise<LegalCaseRecord> => {
      if (!user || !chamber) {
        throw new Error('Нет активного доступа к базе.');
      }
      if (offlineMode) throw new Error('В офлайн-режиме изменения запрещены.');
      const saved = await saveChamberCase(chamber.id, {
        ...payload,
        authorId: user.uid,
        authorName: user.displayName || user.email || 'Пользователь',
      });
      setCases((prev) => [saved, ...prev.filter((c) => c.id !== saved.id)]);
      return saved;
    },
    [user, chamber, offlineMode],
  );

  const handleDeleteCase = useCallback(
    async (caseId: string) => {
      if (!user || !chamber) return;
      if (offlineMode) throw new Error('В офлайн-режиме изменения запрещены.');
      await deleteChamberCase(chamber.id, caseId);
      setCases((prev) => prev.filter((c) => c.id !== caseId));
      setSelectedCase((prev) => (prev?.id === caseId ? null : prev));
    },
    [user, chamber, offlineMode],
  );

  const handleSaveCharter = useCallback(
    async (next: Omit<CharterConfig, 'updatedAtMs'>) => {
      if (!user || !chamber) {
        throw new Error('Нет активного доступа к базе.');
      }
      if (offlineMode) throw new Error('В офлайн-режиме изменения запрещены.');
      const saved = await saveChamberCharter(chamber.id, next, user.uid);
      setCharter(saved);
    },
    [user, chamber, offlineMode],
  );

  const handleUpdateUserAccess = useCallback(
    async (targetUid: string, status: AccessStatus, nextPerms: UserPermissions) => {
      if (!user || !chamber) {
        throw new Error('Нет активного доступа.');
      }
      if (offlineMode) throw new Error('В офлайн-режиме изменения запрещены.');
      await updateAccessRequestPermissions(targetUid, chamber.id, status, nextPerms);
    },
    [user, chamber, offlineMode],
  );

  const handleDeleteAccessRequest = useCallback(async (targetUid: string) => {
    if (offlineMode) throw new Error('В офлайн-режиме изменения запрещены.');
    await deleteAccessRequestRecord(targetUid);
  }, [offlineMode]);

  const handleToggleExternalAi = useCallback(
    async (enabled: boolean) => {
      if (!user || !chamber) {
        throw new Error('Нет активного доступа.');
      }
      if (offlineMode) throw new Error('В офлайн-режиме изменения запрещены.');
      const saved = await saveChamberLlmSettings(chamber.id, enabled, user.uid);
      setAllowExternalAi(saved.allowExternalAi);
    },
    [user, chamber, offlineMode],
  );

  if (serviceRecovering) {
    return (
      <div className="min-h-screen grid place-items-center bg-[#101014] text-white px-6">
        <div className="w-full max-w-md rounded-2xl border border-[#2B2B35] bg-[#1B1B22] p-8 text-center shadow-2xl">
          <div className="mb-8 font-mono text-xl font-bold tracking-[0.16em]">M<span className="text-[#E11D67]">·</span>PVS</div>
          <div className="mx-auto mb-6 h-10 w-10 animate-spin rounded-full border-[3px] border-[#383842] border-t-[#E11D67]" />
          <h1 className="mb-2 text-xl font-bold">Восстанавливаем соединение</h1>
          <p className="text-sm leading-6 text-[#A1A1AA]">Сервер временно недоступен или перезапускается. Mini-PVS автоматически повторит подключение, не закрывайте страницу.</p>
          {authError && (
            <div className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-left text-xs leading-5 text-amber-100 break-words">
              <div className="mb-1 font-semibold">Диагностика подключения</div>
              {authError}
            </div>
          )}
          <div className="mt-7 h-1 overflow-hidden rounded-full bg-[#30303A]">
            <div className="h-full w-2/5 animate-pulse rounded-full bg-[#E11D67]" />
          </div>
          <p className="mt-4 text-xs text-[#71717A]">Следующая проверка через несколько секунд</p>
        </div>
      </div>
    );
  }

  if (!authReady || !user || accessLoading || !isApprovedPortal || !chamber) {
    return (
      <AuthGate
        loading={!authReady || (Boolean(user) && accessLoading)}
        isSignedIn={Boolean(user)}
        userEmail={user?.email || null}
        accessStatus={accessRecord?.status || null}
        authError={authError}
        theme={theme}
        onToggleTheme={toggleTheme}
        onSignIn={handleSignIn}
        onSignOut={handleSignOut}
        onRefreshStatus={handleRefreshStatus}
      />
    );
  }

  const pendingCount = allAccessRequests.filter((r) => r.status === 'pending').length;

  return (
    <div className="app-shell min-h-screen flex flex-col bg-slate-50 dark:bg-[#121215] text-slate-900 dark:text-[#F3F4F6] transition-colors">
      {offlineMode ? <div className="bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200 px-4 py-2 text-center text-sm">Офлайн-режим: доступны только ранее загруженные данные. Изменения и запросы к ИИ отключены.</div> : null}
      <TopBar
        activeTab={activeTab}
        availableTabs={availableTabs}
        onSelectTab={setActiveTab}
        onOpenAccessModal={() => setAccessModalOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        canManageAccess={canManageAccess}
        isOwner={isOwner}
        pendingCount={pendingCount}
        usageSummary={usageSummary}
        usageLoading={usageLoading}
        onRefreshUsage={() => void refreshUsage()}
      />

      <main className={`flex-1 w-full mx-auto ${activeTab === 'workbench' ? 'max-w-none px-0 py-4 sm:py-6' : 'max-w-[1360px] px-4 sm:px-6 py-6 sm:py-8'}`}>
        {syncLoading && acts.length === 0 && availableTabs.length > 0 ? (
          <div className="py-12 text-center text-sm text-slate-500 dark:text-[#9CA3AF]">
            Загрузка базы...
          </div>
        ) : null}

        {availableTabs.length === 0 ? (
          <div className="max-w-lg mx-auto my-12 bg-white dark:bg-[#1B1B20] border border-slate-200 dark:border-[#2A2A33] rounded-lg p-6 text-center space-y-4">
            <h1 className="font-display text-xl font-bold text-slate-900 dark:text-white">
              Доступ подтверждён
            </h1>
            <p className="text-sm text-slate-600 dark:text-[#A1A1AA]">
              {canManageAccess
                ? 'У вас открыт доступ к управлению заявками пользователей.'
                : 'Рабочие разделы для вашей учётной записи пока не выбраны владельцем.'}
            </p>
            <button
              type="button"
              onClick={() => setAccessModalOpen(true)}
              className="inline-flex items-center justify-center px-4 py-2 text-xs sm:text-sm font-medium text-white bg-[#D9165E] hover:bg-[#C01252] dark:bg-[#E11D67] dark:hover:bg-[#F02672] rounded-md"
            >
              {canManageAccess ? 'Открыть заявки и доступ' : 'Посмотреть права доступа'}
            </button>
          </div>
        ) : (
          <>
            {activeTab === 'workbench' && canAnalyze && !offlineMode && (
              <LegalWorkbench
                chamberId={chamber.id}
                acts={acts}
                      actsReady={authReady && !syncLoading}
                charter={charter}
                selectedCase={selectedCase}
                canEditLaws={canEditLaws}
                canEditArchive={canEditArchive && !offlineMode}
                isOwner={isOwner}
                usageSummary={usageSummary}
                onRefreshUsage={refreshUsage}
                onSaveCase={handleSaveCase}
                onClearSelectedCase={() => setSelectedCase(null)}
                onNavigateToLaws={() => setActiveTab('laws')}
              />
            )}

            {activeTab === 'workbench' && canAnalyze && offlineMode && (
              <div className="mx-auto max-w-xl rounded-xl border border-amber-300 bg-amber-50 p-6 text-center text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">Рабочая область ИИ недоступна без интернета. Ранее загруженные нормативные акты доступны во вкладке «НПА».</div>
            )}
            {activeTab === 'laws' && canViewLaws && (
              <LegislationRegistry
                acts={acts}
                canEdit={canEditLaws && !offlineMode}
                onSaveAct={handleSaveAct}
                onDeleteAct={handleDeleteAct}
              />
            )}

            {activeTab === 'archive' && canViewArchive && (
              <CaseArchive
                key={user.uid}
                cases={cases}
                currentUserId={user.uid}
                canAnalyze={canAnalyze}
                canEditArchive={canEditArchive}
                onOpenCase={(record) => {
                  setSelectedCase(record);
                  setActiveTab('workbench');
                }}
                onDeleteCase={handleDeleteCase}
              />
            )}

            {activeTab === 'rules' && canViewCharter && (
              <RulesCharterView
                charter={charter}
                canEdit={canEditCharter && !offlineMode}
                onSaveCharter={handleSaveCharter}
              />
            )}
          </>
        )}
      </main>

      <footer className="border-t border-slate-200 dark:border-[#2A2A32] bg-white dark:bg-[#19191D]">
        <div className="max-w-[1360px] mx-auto px-4 sm:px-6 py-3.5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs text-slate-500 dark:text-[#9CA3AF]">
          <span>Верховный суд штата San Andreas · Majestic Role Play, сервер Orlando</span>
          <span>Материалы для ролевой игры</span>
        </div>
      </footer>

      <SettingsPanel
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        theme={theme}
        onThemeChange={setTheme}
        showUpdates={getNativePlatform() === 'windows'}
        onOpenDevices={() => {
          setSettingsOpen(false);
          setDeviceModalOpen(true);
        }}
      />

      <DeviceManagementModal
        isOpen={deviceModalOpen}
        onClose={() => setDeviceModalOpen(false)}
        user={user}
        onGlobalSignOut={handleGlobalSignOut}
      />

      <AccessManagementModal
        isOpen={accessModalOpen}
        onClose={() => setAccessModalOpen(false)}
        user={user}
        chamberId={chamber.id}
        myPermissions={permissions}
        requests={allAccessRequests}
        allowExternalAi={allowExternalAi}
        onToggleExternalAi={handleToggleExternalAi}
        onUpdateUserAccess={handleUpdateUserAccess}
        onDeleteRequest={handleDeleteAccessRequest}
        onSignOut={handleSignOut}
      />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppContent />
      <DeveloperConsole />
    </ErrorBoundary>
  );
}
