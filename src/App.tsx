import { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { auth, googleProvider, testConnection } from './firebase';
import {
  createChamberInvite,
  deleteChamberAct,
  deleteChamberCase,
  ensureUserChamber,
  fetchChamberAccess,
  fetchChamberActs,
  fetchChamberCases,
  loadLocalActs,
  loadLocalCases,
  makeSafeId,
  revokeChamberInvite,
  saveChamberAct,
  saveChamberCase,
  saveLocalActs,
  saveLocalCases,
  type ChamberSummary,
} from './services/chamberService';
import type {
  AnalysisMode,
  ChamberInvite,
  ChamberMember,
  EditionStatus,
  HierarchyLevel,
  LawAct,
  LegalCaseRecord,
  MatchedArticleRef,
} from './types/legal';
import { parseLegislationText } from './utils/legalParser';
import { ErrorBoundary } from './components/ErrorBoundary';
import { TopBar, type NavTab } from './components/TopBar';
import { LegalWorkbench } from './components/LegalWorkbench';
import { LegislationRegistry } from './components/LegislationRegistry';
import { CaseArchive } from './components/CaseArchive';
import { RulesCharterView } from './components/RulesCharterView';
import { ColleagueAccessModal } from './components/ColleagueAccessModal';

function getInviteFromUrl(): { chamberId: string; inviteCode: string } | null {
  const params = new URLSearchParams(window.location.search);
  const chamberId = params.get('chamber');
  const inviteCode = params.get('invite');
  if (chamberId && inviteCode) {
    return { chamberId, inviteCode };
  }
  return null;
}

function AppContent() {
  const [activeTab, setActiveTab] = useState<NavTab>('workbench');
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [chamber, setChamber] = useState<ChamberSummary | null>(null);
  const [syncLoading, setSyncLoading] = useState(false);
  const [authError, setAuthError] = useState('');
  const [accessModalOpen, setAccessModalOpen] = useState(false);

  const [acts, setActs] = useState<LawAct[]>([]);
  const [cases, setCases] = useState<LegalCaseRecord[]>([]);
  const [members, setMembers] = useState<ChamberMember[]>([]);
  const [invites, setInvites] = useState<ChamberInvite[]>([]);
  const [selectedCase, setSelectedCase] = useState<LegalCaseRecord | null>(null);

  const [pendingInvite] = useState<{ chamberId: string; inviteCode: string } | null>(() =>
    getInviteFromUrl(),
  );

  // Startup connection validation
  useEffect(() => {
    void testConnection();
  }, []);

  // Auth listener
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  // Load either Firestore chamber (when signed in) or Local Sandbox (when guest)
  useEffect(() => {
    if (!authReady) return;

    if (!user) {
      setChamber(null);
      setMembers([]);
      setInvites([]);
      setActs(loadLocalActs());
      setCases(loadLocalCases());
      return;
    }

    let cancelled = false;
    setSyncLoading(true);
    setAuthError('');

    (async () => {
      try {
        const activeChamber = await ensureUserChamber(user, pendingInvite);
        if (cancelled) return;
        setChamber(activeChamber);

        const [loadedActs, loadedCases, accessData] = await Promise.all([
          fetchChamberActs(activeChamber.id),
          fetchChamberCases(activeChamber.id),
          fetchChamberAccess(activeChamber.id, activeChamber.myRole === 'owner'),
        ]);

        if (cancelled) return;
        setActs(loadedActs);
        setCases(loadedCases);
        setMembers(accessData.members);
        setInvites(accessData.invites);

        if (pendingInvite) {
          const cleanUrl = new URL(window.location.href);
          cleanUrl.searchParams.delete('chamber');
          cleanUrl.searchParams.delete('invite');
          window.history.replaceState({}, '', cleanUrl.toString());
        }
      } catch (err) {
        if (!cancelled) {
          setAuthError(
            err instanceof Error
              ? err.message
              : 'Не удалось загрузить данные облачной базы.',
          );
        }
      } finally {
        if (!cancelled) setSyncLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [authReady, user, pendingInvite]);

  const handleSignIn = useCallback(async () => {
    setAuthError('');
    try {
      await signInWithPopup(auth, googleProvider);
      setAccessModalOpen(false);
    } catch (err) {
      setAuthError(
        err instanceof Error ? `Ошибка входа: ${err.message}` : 'Не удалось выполнить вход.',
      );
    }
  }, []);

  const handleSignOut = useCallback(async () => {
    setAuthError('');
    await signOut(auth);
    setAccessModalOpen(false);
  }, []);

  const handleSaveAct = useCallback(
    async (input: {
      id?: string;
      title: string;
      shortCode: string;
      hierarchyLevel: HierarchyLevel;
      editionDate: string;
      editionStatus: EditionStatus;
      fullText: string;
    }) => {
      if (user && chamber) {
        const saved = await saveChamberAct(chamber.id, input, user.uid);
        setActs((prev) => {
          const filtered = prev.filter((a) => a.id !== saved.id);
          return [...filtered, saved].sort((a, b) => a.hierarchyLevel - b.hierarchyLevel);
        });
        return;
      }

      const now = Date.now();
      const actId = input.id || makeSafeId('act');
      const articles = parseLegislationText(input.fullText);
      const nextAct: LawAct = {
        id: actId,
        chamberId: 'local-sandbox',
        title: input.title,
        shortCode: input.shortCode,
        hierarchyLevel: input.hierarchyLevel,
        editionDate: input.editionDate,
        editionStatus: input.editionStatus,
        articleCount: articles.length,
        charCount: input.fullText.length,
        chunkCount: 1,
        fullText: input.fullText,
        articles,
        authorId: 'local',
        createdAtMs: now,
        updatedAtMs: now,
      };
      setActs((prev) => {
        const updated = [...prev.filter((a) => a.id !== actId), nextAct].sort(
          (a, b) => a.hierarchyLevel - b.hierarchyLevel,
        );
        saveLocalActs(updated);
        return updated;
      });
    },
    [user, chamber],
  );

  const handleDeleteAct = useCallback(
    async (actId: string) => {
      if (user && chamber) {
        await deleteChamberAct(chamber.id, actId);
        setActs((prev) => prev.filter((a) => a.id !== actId));
        return;
      }
      setActs((prev) => {
        const updated = prev.filter((a) => a.id !== actId);
        saveLocalActs(updated);
        return updated;
      });
    },
    [user, chamber],
  );

  const handleSaveCase = useCallback(
    async (payload: {
      id?: string;
      title: string;
      mode: AnalysisMode;
      documentType: string;
      inputFacts: string;
      outputMarkdown: string;
      citedActs: string[];
      matchedRefs?: MatchedArticleRef[];
    }): Promise<LegalCaseRecord> => {
      if (user && chamber) {
        const saved = await saveChamberCase(chamber.id, {
          ...payload,
          authorId: user.uid,
          authorName: user.displayName || user.email || 'Судья',
        });
        setCases((prev) => [saved, ...prev.filter((c) => c.id !== saved.id)]);
        return saved;
      }

      const now = Date.now();
      const caseId = payload.id || makeSafeId('case');
      const localRecord: LegalCaseRecord = {
        id: caseId,
        chamberId: 'local-sandbox',
        title: payload.title,
        mode: payload.mode,
        documentType: payload.documentType,
        inputFacts: payload.inputFacts,
        outputMarkdown: payload.outputMarkdown,
        citedActs: payload.citedActs,
        matchedRefs: payload.matchedRefs,
        authorId: 'local',
        authorName: 'Локальный стенд',
        createdAtMs: now,
        updatedAtMs: now,
      };
      setCases((prev) => {
        const updated = [localRecord, ...prev.filter((c) => c.id !== caseId)];
        saveLocalCases(updated);
        return updated;
      });
      return localRecord;
    },
    [user, chamber],
  );

  const handleDeleteCase = useCallback(
    async (caseId: string) => {
      if (user && chamber) {
        await deleteChamberCase(chamber.id, caseId);
        setCases((prev) => prev.filter((c) => c.id !== caseId));
        return;
      }
      setCases((prev) => {
        const updated = prev.filter((c) => c.id !== caseId);
        saveLocalCases(updated);
        return updated;
      });
    },
    [user, chamber],
  );

  const handleCreateInvite = useCallback(
    async (invitedEmail: string, role: 'editor' | 'analyst') => {
      if (!user || !chamber) {
        throw new Error('Требуется вход в облачную базу.');
      }
      const created = await createChamberInvite(chamber.id, invitedEmail, role, user.uid);
      setInvites((prev) => [created, ...prev]);
      return created;
    },
    [user, chamber],
  );

  const handleRevokeInvite = useCallback(
    async (inviteId: string) => {
      if (!user || !chamber) return;
      await revokeChamberInvite(chamber.id, inviteId);
      setInvites((prev) => prev.filter((i) => i.id !== inviteId));
    },
    [user, chamber],
  );

  const canEditLaws = !user || !chamber ? true : chamber.myRole !== 'analyst';

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onOpenAccessModal={() => setAccessModalOpen(true)}
        isSignedIn={Boolean(user)}
      />

      {/* Contextual Cloud / Invite Banner */}
      {authReady && (
        <div className="bg-white border-b border-slate-200">
          <div className="max-w-[1360px] mx-auto px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            {user ? (
              <span>
                Общая база: <strong className="font-medium text-slate-900">{chamber?.title || 'Подключение...'}</strong> · {user.email}
              </span>
            ) : (
              <span>
                {pendingInvite
                  ? 'Вы открыли пригласительную ссылку коллеги. Войдите через Google, чтобы подключиться к общей базе законов.'
                  : 'Локальный режим · данные сохраняются в этом браузере. Войдите через Google для общей базы с другом.'}
              </span>
            )}
            {syncLoading && <span className="font-mono-tabular">Синхронизация с облаком...</span>}
          </div>
        </div>
      )}

      <main className="flex-1 max-w-[1360px] w-full mx-auto px-4 sm:px-6 py-6 sm:py-8">
        {activeTab === 'workbench' && (
          <LegalWorkbench
            acts={acts}
            selectedCase={selectedCase}
            onSaveCase={handleSaveCase}
            onNavigateToLaws={() => setActiveTab('laws')}
          />
        )}

        {activeTab === 'laws' && (
          <LegislationRegistry
            acts={acts}
            canEdit={canEditLaws}
            onSaveAct={handleSaveAct}
            onDeleteAct={handleDeleteAct}
          />
        )}

        {activeTab === 'archive' && (
          <CaseArchive
            cases={cases}
            onOpenCase={(record) => {
              setSelectedCase(record);
              setActiveTab('workbench');
            }}
            onDeleteCase={handleDeleteCase}
          />
        )}

        {activeTab === 'rules' && <RulesCharterView />}
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="max-w-[1360px] mx-auto px-4 sm:px-6 py-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs text-slate-500">
          <span>
            Материалы носят вымышленный характер для ролевой игры · Majestic Role Play, сервер Orlando
          </span>
          <span>Верховный суд штата San Andreas</span>
        </div>
      </footer>

      <ColleagueAccessModal
        isOpen={accessModalOpen}
        onClose={() => setAccessModalOpen(false)}
        user={user}
        chamber={chamber}
        members={members}
        invites={invites}
        authError={authError}
        onSignIn={handleSignIn}
        onSignOut={handleSignOut}
        onCreateInvite={handleCreateInvite}
        onRevokeInvite={handleRevokeInvite}
      />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppContent />
    </ErrorBoundary>
  );
}
