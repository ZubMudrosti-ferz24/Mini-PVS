import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserX,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type {
  AccessRequestRecord,
  AccessStatus,
  AuditLogEntry,
  AuditLogsResponse,
  LlmOverviewResponse,
  LlmSlotTestResult,
  UserPermissions,
} from '../types/legal';
import { auth } from '../firebase';
import { authenticatedApiFetch } from '../services/sessionClient';
import {
  canAccessAnyFeature,
  createEmptyPermissions,
  createFullOwnerPermissions,
  formatPermissionSummary,
  isPrimaryOwnerEmail,
  normalizePermissions,
} from '../utils/permissions';

interface AccessManagementModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: User;
  chamberId?: string;
  myPermissions: UserPermissions;
  requests: AccessRequestRecord[];
  allowExternalAi: boolean;
  onToggleExternalAi: (enabled: boolean) => Promise<void>;
  onUpdateUserAccess: (
    targetUid: string,
    status: AccessStatus,
    permissions: UserPermissions,
  ) => Promise<void>;
  onDeleteRequest: (targetUid: string) => Promise<void>;
  onSignOut: () => Promise<void>;
}

interface PermissionCheckboxItem {
  key: keyof Omit<UserPermissions, 'fullOwner'>;
  label: string;
}

type ModalSection = 'access' | 'llm' | 'audit';

const GRANULAR_PERMISSIONS: PermissionCheckboxItem[] = [
  { key: 'analyze', label: 'Анализ дел и подготовка актов (ИИ)' },
  { key: 'viewLaws', label: 'База НПА: просмотр' },
  { key: 'editLaws', label: 'База НПА: добавление и редактирование' },
  { key: 'viewArchive', label: 'Архив дел: просмотр' },
  { key: 'editArchive', label: 'Архив дел: сохранение и удаление' },
  { key: 'viewCharter', label: 'Регламент ТЗ: просмотр' },
  { key: 'editCharter', label: 'Регламент ТЗ: загрузка и изменение' },
  { key: 'manageAccess', label: 'Управление заявками и доступом' },
];

const ROLE_LABELS: Record<'writer' | 'checker' | 'both', string> = {
  writer: 'Написание (writer)',
  checker: 'Проверка (checker)',
  both: 'Написание и проверка (both)',
};

export const AccessManagementModal: React.FC<AccessManagementModalProps> = ({
  isOpen,
  onClose,
  user,
  chamberId = '',
  myPermissions,
  requests,
  allowExternalAi,
  onToggleExternalAi,
  onUpdateUserAccess,
  onDeleteRequest,
  onSignOut,
}) => {
  const [section, setSection] = useState<ModalSection>('access');
  const [drafts, setDrafts] = useState<Record<string, UserPermissions>>({});
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string>('');
  const [savedUid, setSavedUid] = useState<string | null>(null);

  const [llmOverview, setLlmOverview] = useState<LlmOverviewResponse | null>(null);
  const [llmLoading, setLlmLoading] = useState<boolean>(false);
  const [llmError, setLlmError] = useState<string>('');
  const [savingExternalToggle, setSavingExternalToggle] = useState<boolean>(false);
  const [testingSlot, setTestingSlot] = useState<number | null>(null);
  const [slotTests, setSlotTests] = useState<Record<number, LlmSlotTestResult>>({});

  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [auditPersistent, setAuditPersistent] = useState<boolean>(true);
  const [auditLoading, setAuditLoading] = useState<boolean>(false);
  const [auditError, setAuditError] = useState<string>('');

  useEffect(() => {
    const next: Record<string, UserPermissions> = {};
    for (const r of requests) {
      next[r.uid] = normalizePermissions(r.permissions);
    }
    setDrafts(next);
  }, [requests]);

  const canManage = myPermissions.fullOwner || myPermissions.manageAccess;
  const canGrantFullOwner = isPrimaryOwnerEmail(user.email) || myPermissions.fullOwner;

  const fetchAuditLogs = async () => {
    if (!canGrantFullOwner) return;
    setAuditLoading(true);
    setAuditError('');
    try {
      const idToken = await auth.currentUser?.getIdToken();
      const qs = chamberId ? `?chamberId=${encodeURIComponent(chamberId)}` : '';
      const res = await authenticatedApiFetch(`/api/audit-logs${qs}`, {
        headers: idToken ? { Authorization: `Bearer ${idToken}` } : {},
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Не удалось загрузить журнал действий.');
      }
      const typed = data as AuditLogsResponse;
      setAuditLogs(typed.entries || []);
      setAuditPersistent(Boolean(typed.persistent));
    } catch (err) {
      setAuditError(err instanceof Error ? err.message : 'Ошибка загрузки журнала.');
    } finally {
      setAuditLoading(false);
    }
  };

  useEffect(() => {
    if (!isOpen) {
      setSection('access');
      return;
    }
    if (section === 'audit' && canGrantFullOwner) {
      void fetchAuditLogs();
      return;
    }
    if (section !== 'llm' || !canGrantFullOwner) return;

    let cancelled = false;
    setLlmLoading(true);
    setLlmError('');
    (async () => {
      try {
        const idToken = await auth.currentUser?.getIdToken();
        const res = await authenticatedApiFetch('/api/llm/slots', {
          headers: idToken ? { Authorization: `Bearer ${idToken}` } : {},
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Не удалось загрузить конфигурацию моделей.');
        }
        if (!cancelled) {
          setLlmOverview(data as LlmOverviewResponse);
        }
      } catch (err) {
        if (!cancelled) {
          setLlmError(err instanceof Error ? err.message : 'Ошибка загрузки настроек ИИ.');
        }
      } finally {
        if (!cancelled) setLlmLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isOpen, section, canGrantFullOwner, chamberId]);

  if (!isOpen) return null;

  const pendingList = requests.filter((r) => r.status === 'pending');
  const approvedList = requests.filter((r) => r.status === 'approved');
  const rejectedList = requests.filter((r) => r.status === 'rejected');
  const blockedList = requests.filter((r) => r.status === 'blocked');

  const getDraft = (record: AccessRequestRecord): UserPermissions => {
    return drafts[record.uid] || normalizePermissions(record.permissions);
  };

  const setDraftFor = (uid: string, nextPerms: UserPermissions) => {
    setActionError('');
    setDrafts((prev) => ({
      ...prev,
      [uid]: normalizePermissions(nextPerms),
    }));
  };

  const toggleFullOwner = (record: AccessRequestRecord, checked: boolean) => {
    if (!canGrantFullOwner) return;
    if (checked) {
      setDraftFor(record.uid, createFullOwnerPermissions());
    } else {
      const current = getDraft(record);
      setDraftFor(record.uid, {
        ...current,
        fullOwner: false,
      });
    }
  };

  const toggleGranular = (
    record: AccessRequestRecord,
    key: keyof Omit<UserPermissions, 'fullOwner'>,
    checked: boolean,
  ) => {
    const current = getDraft(record);
    const updated: UserPermissions = {
      ...current,
      fullOwner: false,
      [key]: checked,
    };
    if (key === 'viewLaws' && !checked) updated.editLaws = false;
    if (key === 'viewArchive' && !checked) updated.editArchive = false;
    if (key === 'viewCharter' && !checked) updated.editCharter = false;
    setDraftFor(record.uid, updated);
  };

  const handleApplyAccess = async (record: AccessRequestRecord, status: AccessStatus) => {
    setActionError('');
    const chosen = status === 'rejected' ? createEmptyPermissions() : getDraft(record);
    if (status === 'approved' && !canAccessAnyFeature(chosen)) {
      setActionError(
        `Выберите «Полный доступ» или хотя бы одну функцию для ${record.email} перед одобрением.`,
      );
      return;
    }

    setBusyUid(record.uid);
    try {
      await onUpdateUserAccess(record.uid, status, chosen);
      setSavedUid(record.uid);
      setTimeout(() => setSavedUid(null), 2000);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Не удалось обновить права доступа.');
    } finally {
      setBusyUid(null);
    }
  };

  const handleDelete = async (record: AccessRequestRecord) => {
    setActionError('');
    setBusyUid(record.uid);
    try {
      await onDeleteRequest(record.uid);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Не удалось удалить запись.');
    } finally {
      setBusyUid(null);
    }
  };

  const handleExternalToggle = async (checked: boolean) => {
    setLlmError('');
    setSavingExternalToggle(true);
    try {
      await onToggleExternalAi(checked);
    } catch (err) {
      setLlmError(err instanceof Error ? err.message : 'Не удалось сохранить настройку.');
    } finally {
      setSavingExternalToggle(false);
    }
  };

  const handleTestSlot = async (slot: 1 | 2 | 3) => {
    setLlmError('');
    setTestingSlot(slot);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      const res = await authenticatedApiFetch('/api/llm/test-slot', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        body: JSON.stringify({ slot }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Не удалось проверить подключение.');
      }
      setSlotTests((prev) => ({
        ...prev,
        [slot]: data as LlmSlotTestResult,
      }));
    } catch (err) {
      setLlmError(err instanceof Error ? err.message : 'Ошибка проверки подключения.');
    } finally {
      setTestingSlot(null);
    }
  };

  const renderUserCard = (record: AccessRequestRecord) => {
    const isOwnerAccount = isPrimaryOwnerEmail(record.email);
    const draft = getDraft(record);
    const isBusy = busyUid === record.uid;
    const isSaved = savedUid === record.uid;
    const dateLabel = new Date(record.requestedAtMs || record.updatedAtMs).toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

    return (
      <div
        key={record.uid}
        className="p-4 rounded-lg border border-slate-200 dark:border-[#2E2E38] bg-slate-50/70 dark:bg-[#141418] space-y-3"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-slate-900 dark:text-white">
                {record.displayName}
              </span>
              {isOwnerAccount && (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded bg-[#D9165E]/10 text-[#D9165E] dark:text-[#F43F85]">
                  <ShieldCheck className="w-3 h-3" aria-hidden="true" />
                  Владелец
                </span>
              )}
            </div>
            <div className="text-xs text-slate-600 dark:text-[#9CA3AF] break-all mt-0.5">
              {record.email} · {dateLabel}
            </div>
            {record.status === 'approved' && !isOwnerAccount && (
              <div className="text-xs text-slate-700 dark:text-[#D4D4D8] mt-1">
                Текущие права: {formatPermissionSummary(record.permissions)}
              </div>
            )}
          </div>

          {isSaved && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
              <Check className="w-3.5 h-3.5" aria-hidden="true" />
              Сохранено
            </span>
          )}
        </div>

        {!isOwnerAccount && (
          <>
            <div className="pt-2 border-t border-slate-200 dark:border-[#262630] space-y-2.5">
              <label className="flex items-center gap-2.5 text-xs sm:text-sm font-semibold text-slate-900 dark:text-white cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.fullOwner}
                  disabled={!canGrantFullOwner || isBusy}
                  onChange={(e) => toggleFullOwner(record, e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 dark:border-[#3A3A46] accent-[#D9165E]"
                />
                <span>Полный доступ (уровень владельца)</span>
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pl-1">
                {GRANULAR_PERMISSIONS.map((perm) => {
                  const checked = draft.fullOwner || draft[perm.key];
                  return (
                    <label
                      key={perm.key}
                      className={`flex items-center gap-2 text-xs cursor-pointer ${
                        draft.fullOwner
                          ? 'text-slate-500 dark:text-[#71717A]'
                          : 'text-slate-700 dark:text-[#D4D4D8]'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={draft.fullOwner || isBusy}
                        onChange={(e) => toggleGranular(record, perm.key, e.target.checked)}
                        className="h-3.5 w-3.5 rounded border-slate-300 dark:border-[#3A3A46] accent-[#D9165E]"
                      />
                      <span>{perm.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="pt-2 flex flex-wrap items-center gap-2">
              {record.status !== 'approved' ? (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => handleApplyAccess(record, 'approved')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#D9165E] hover:bg-[#C01252] dark:bg-[#E11D67] dark:hover:bg-[#F02672] rounded-md disabled:opacity-50"
                >
                  <UserCheck className="w-3.5 h-3.5" aria-hidden="true" />
                  {isBusy ? 'Сохранение...' : record.status === 'blocked' ? 'Разблокировать' : 'Одобрить доступ'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => handleApplyAccess(record, 'approved')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#D9165E] hover:bg-[#C01252] dark:bg-[#E11D67] dark:hover:bg-[#F02672] rounded-md disabled:opacity-50"
                >
                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  {isBusy ? 'Сохранение...' : record.status === 'blocked' ? 'Разблокировать' : 'Сохранить права'}
                </button>
              )}

              {record.status === 'approved' ? (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => handleApplyAccess(record, 'blocked')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 dark:text-red-300 bg-white dark:bg-[#23232A] border border-red-300 dark:border-red-900 rounded-md hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50"
                >
                  <UserX className="w-3.5 h-3.5" aria-hidden="true" />
                  Заблокировать
                </button>
              ) : record.status !== 'rejected' && record.status !== 'blocked' ? (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => handleApplyAccess(record, 'rejected')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-[#D4D4D8] bg-white dark:bg-[#23232A] border border-slate-300 dark:border-[#343440] rounded-md hover:bg-slate-50 dark:hover:bg-[#2D2D36] disabled:opacity-50"
                >
                  <UserX className="w-3.5 h-3.5" aria-hidden="true" />
                  Отклонить
                </button>
              ) : null}

              {record.uid !== user.uid && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => handleDelete(record)}
                  aria-label={`Удалить запись ${record.email}`}
                  className="ml-auto inline-flex items-center gap-1 px-2.5 py-1.5 text-xs text-slate-500 dark:text-[#9CA3AF] hover:text-red-700 dark:hover:text-red-400 border border-slate-200 dark:border-[#343440] rounded-md"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  Удалить
                </button>
              )}
            </div>
          </>
        )}
      </div>
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="access-modal-title"
      className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-black/75 flex items-center justify-center p-4"
    >
      <div className="bg-white dark:bg-[#1B1B20] border border-slate-200 dark:border-[#2A2A33] rounded-lg max-w-2xl w-full max-h-[88vh] flex flex-col">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-[#2A2A33] flex items-center justify-between gap-4">
          <div>
            <h2 id="access-modal-title" className="font-display text-xl font-bold text-slate-900 dark:text-white">
              {canGrantFullOwner
                ? 'Управление палатой и доступом'
                : canManage
                ? 'Заявки и управление доступом'
                : 'Аккаунт и права доступа'}
            </h2>
            <p className="text-xs text-slate-600 dark:text-[#9CA3AF] mt-0.5">
              {user.email} · {formatPermissionSummary(myPermissions)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть окно доступа"
            className="p-1.5 text-slate-500 dark:text-[#A1A1AA] hover:text-slate-900 dark:hover:text-white rounded-md"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {canGrantFullOwner && (
          <div
            role="tablist"
            aria-label="Разделы настроек владельца"
            className="px-5 pt-3 border-b border-slate-200 dark:border-[#2A2A33] flex items-center gap-2 overflow-x-auto bg-slate-50/50 dark:bg-[#16161B]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={section === 'access'}
              onClick={() => setSection('access')}
              className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                section === 'access'
                  ? 'border-[#D9165E] text-slate-900 dark:text-white'
                  : 'border-transparent text-slate-600 dark:text-[#9CA3AF] hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Доступ и заявки ({requests.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={section === 'llm'}
              onClick={() => setSection('llm')}
              className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                section === 'llm'
                  ? 'border-[#D9165E] text-slate-900 dark:text-white'
                  : 'border-transparent text-slate-600 dark:text-[#9CA3AF] hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Нейросети и резерв
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={section === 'audit'}
              onClick={() => setSection('audit')}
              className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                section === 'audit'
                  ? 'border-[#D9165E] text-slate-900 dark:text-white'
                  : 'border-transparent text-slate-600 dark:text-[#9CA3AF] hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Журнал действий
            </button>
          </div>
        )}

        <div className="p-5 overflow-y-auto space-y-5">
          {section === 'access' ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-[#2A2A33]">
                <div className="text-sm">
                  <div className="font-semibold text-slate-900 dark:text-white">
                    {user.displayName || user.email}
                  </div>
                  <div className="text-xs text-slate-600 dark:text-[#9CA3AF] mt-0.5">
                    {isPrimaryOwnerEmail(user.email)
                      ? 'Постоянный владелец системы'
                      : formatPermissionSummary(myPermissions)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onSignOut}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-[#D4D4D8] bg-white dark:bg-[#23232A] border border-slate-300 dark:border-[#343440] rounded-md hover:bg-slate-50 dark:hover:bg-[#2D2D36]"
                >
                  <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                  Выйти
                </button>
              </div>

              {actionError && (
                <div
                  role="alert"
                  className="p-3 bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800/60 rounded-md text-xs text-red-800 dark:text-red-300"
                >
                  {actionError}
                </div>
              )}

              {canManage && (
                <div className="space-y-6">
                  <div className="space-y-2.5">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Ожидают подтверждения ({pendingList.length})
                    </h3>
                    {pendingList.length === 0 ? (
                      <p className="text-xs text-slate-500 dark:text-[#9CA3AF]">
                        Новых заявок на доступ сейчас нет. Когда кто-то войдёт через Google, он сразу появится здесь.
                      </p>
                    ) : (
                      <div className="space-y-3">{pendingList.map(renderUserCard)}</div>
                    )}
                  </div>

                  <div className="space-y-2.5 pt-4 border-t border-slate-200 dark:border-[#2A2A33]">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Одобренные пользователи ({approvedList.length})
                    </h3>
                    <div className="space-y-3">{approvedList.map(renderUserCard)}</div>
                  </div>

                  {rejectedList.length > 0 && (
                    <div className="space-y-2.5 pt-4 border-t border-slate-200 dark:border-[#2A2A33]">
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                        Отклонённые / отозванные ({rejectedList.length})
                      </h3>
                      <div className="space-y-3">{rejectedList.map(renderUserCard)}</div>
                    </div>
                  )}

                  {blockedList.length > 0 && (
                    <div className="space-y-2.5 pt-4 border-t border-slate-200 dark:border-[#2A2A33]">
                      <h3 className="text-sm font-semibold text-red-700 dark:text-red-300">
                        Заблокированные пользователи ({blockedList.length})
                      </h3>
                      <div className="space-y-3">{blockedList.map(renderUserCard)}</div>
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            <div className="space-y-5">
              {llmError && (
                <div
                  role="alert"
                  className="p-3 bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800/60 rounded-md text-xs text-red-800 dark:text-red-300"
                >
                  {llmError}
                </div>
              )}

              <div className="p-4 rounded-lg border border-slate-200 dark:border-[#2E2E38] bg-slate-50/70 dark:bg-[#141418] space-y-2.5">
                <label className="flex items-start gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allowExternalAi}
                    disabled={savingExternalToggle}
                    onChange={(e) => handleExternalToggle(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 dark:border-[#3A3A46] accent-[#D9165E]"
                  />
                  <div>
                    <span className="text-sm font-semibold text-slate-900 dark:text-white block">
                      Разрешить резервную внешнюю нейросеть
                    </span>
                    <span className="text-xs text-slate-600 dark:text-[#9CA3AF] block mt-1 leading-relaxed">
                      По умолчанию выключено. Когда выключено, данные дел наружу к сторонним сервисам не уходят. При включении и исчерпании бесплатных лимитов Gemini на внешние слоты (EXT1–EXT3) передаётся только текст дела и выдержки законов без e-mail, UID и имён пользователей.
                    </span>
                  </div>
                </label>
              </div>

              {llmLoading ? (
                <div className="py-6 text-center text-xs text-slate-500 dark:text-[#9CA3AF]">
                  Загрузка конфигурации моделей...
                </div>
              ) : llmOverview ? (
                <>
                  <div className="p-4 rounded-lg border border-slate-200 dark:border-[#2E2E38] space-y-2 text-xs">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Бесплатные модели Google Gemini (серверные Secrets)
                    </h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-slate-700 dark:text-[#D4D4D8]">
                      <div>Основная (MODEL_MAIN): <span className="font-mono">{llmOverview.modelMain}</span></div>
                      <div>Резервная (MODEL_FALLBACK): <span className="font-mono">{llmOverview.modelFallback}</span></div>
                      <div>Проверка (MODEL_CHECK): <span className="font-mono">{llmOverview.modelCheck}</span></div>
                      <div>
                        Ключи:{' '}
                        <span className={llmOverview.hasPrimaryKey ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}>
                          основной {llmOverview.hasPrimaryKey ? 'задан' : 'не задан'}
                        </span>
                        {' · '}
                        <span>резервный {llmOverview.hasBackupKey ? 'задан' : 'не задан'}</span>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-3">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Внешние бесплатные слоты (OpenAI-совместимые)
                    </h3>
                    {llmOverview.slots.map((slot) => {
                      const testResult = slotTests[slot.slot];
                      const isTesting = testingSlot === slot.slot;
                      return (
                        <div
                          key={slot.slot}
                          className="p-4 rounded-lg border border-slate-200 dark:border-[#2E2E38] bg-slate-50/70 dark:bg-[#141418] space-y-2.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="text-sm font-semibold text-slate-900 dark:text-white">
                                  Слот {slot.slot}: {slot.name}
                                </span>
                                <span
                                  className={`text-[11px] font-medium px-2 py-0.5 rounded ${
                                    slot.configured
                                      ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                                      : 'bg-slate-200/70 dark:bg-[#272730] text-slate-600 dark:text-[#9CA3AF]'
                                  }`}
                                >
                                  {slot.configured ? 'Настроен' : 'Пустой слот'}
                                </span>
                              </div>
                              <div className="text-xs text-slate-600 dark:text-[#9CA3AF] mt-1">
                                Роль: {ROLE_LABELS[slot.role]} · Лимит входа: {slot.maxInputTokens.toLocaleString('ru-RU')} токенов
                                {slot.model ? ` · Модель: ${slot.model}` : ''}
                                {slot.baseHost ? ` · ${slot.baseHost}` : ''}
                              </div>
                            </div>

                            <button
                              type="button"
                              disabled={isTesting}
                              onClick={() => handleTestSlot(slot.slot)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-[#D4D4D8] bg-white dark:bg-[#23232A] border border-slate-300 dark:border-[#343440] rounded-md hover:bg-slate-50 dark:hover:bg-[#2D2D36] disabled:opacity-50"
                            >
                              {isTesting ? (
                                <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                              ) : (
                                <Activity className="w-3.5 h-3.5" aria-hidden="true" />
                              )}
                              {isTesting ? 'Проверка...' : 'Проверить подключение'}
                            </button>
                          </div>

                          {testResult && (
                            <div
                              className={`text-xs px-3 py-2 rounded-md border flex items-start gap-2 ${
                                testResult.ok
                                  ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300'
                                  : 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200'
                              }`}
                            >
                              {testResult.ok ? (
                                <Check className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />
                              ) : (
                                <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />
                              )}
                              <span>{testResult.message}</span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              ) : null}
            </div>
          )}

          {section === 'audit' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Журнал обращений к моделям (последние 50)
                </h3>
                <button
                  type="button"
                  disabled={auditLoading}
                  onClick={() => void fetchAuditLogs()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-[#D4D4D8] bg-white dark:bg-[#23232A] border border-slate-300 dark:border-[#343440] rounded-md hover:bg-slate-50 dark:hover:bg-[#2D2D36] disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${auditLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
                  Обновить
                </button>
              </div>

              {!auditPersistent && (
                <div className="p-3 rounded-md bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/50 text-xs text-amber-900 dark:text-amber-200">
                  Журнал хранится только в оперативной памяти сервера до перезапуска. Добавьте переменную <span className="font-mono">FIREBASE_SERVICE_ACCOUNT</span> в Render, чтобы сохранять журнал в Firestore.
                </div>
              )}

              {auditError && (
                <div role="alert" className="p-3 bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800/60 rounded-md text-xs text-red-800 dark:text-red-300">
                  {auditError}
                </div>
              )}

              {auditLoading ? (
                <div className="py-6 text-center text-xs text-slate-500 dark:text-[#9CA3AF]">
                  Загрузка журнала...
                </div>
              ) : auditLogs.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-[#9CA3AF] py-4">
                  Записей пока нет. Они появятся после первого запроса к аналитику.
                </p>
              ) : (
                <div className="space-y-2">
                  {auditLogs.map((entry) => {
                    const dtLabel = new Date(entry.createdAtMs).toLocaleString('ru-RU', {
                      day: '2-digit',
                      month: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit',
                    });
                    return (
                      <div
                        key={entry.id}
                        className="p-3 rounded-lg border border-slate-200 dark:border-[#2E2E38] bg-slate-50/70 dark:bg-[#141418] text-xs space-y-1"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-slate-900 dark:text-white break-all">
                            {entry.userEmail}
                          </span>
                          <span className="font-mono-tabular text-slate-500 dark:text-[#9CA3AF]">
                            {dtLabel}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-slate-700 dark:text-[#D4D4D8]">
                          <span className="px-1.5 py-0.5 rounded bg-slate-200/70 dark:bg-[#272730] font-medium">
                            {entry.mode}
                          </span>
                          <span>
                            {entry.provider} · <span className="font-mono">{entry.model}</span>
                          </span>
                          {entry.fallbackUsed && (
                            <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-800 dark:text-sky-300 font-medium">
                              Резерв
                            </span>
                          )}
                          {entry.externalUsed && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-800 dark:text-amber-300 font-medium">
                              Внешняя сеть
                            </span>
                          )}
                        </div>
                        <div className="font-mono-tabular text-[11px] text-slate-500 dark:text-[#9CA3AF]">
                          Токены: всего {entry.totalTokens} (вход {entry.promptTokens}, кэш {entry.cachedTokens}, выход {entry.candidatesTokens})
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
