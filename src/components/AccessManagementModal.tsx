import React, { useEffect, useState } from 'react';
import { Check, LogOut, ShieldCheck, Trash2, UserCheck, UserX, X } from 'lucide-react';
import type { User } from 'firebase/auth';
import type { AccessRequestRecord, AccessStatus, UserPermissions } from '../types/legal';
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
  myPermissions: UserPermissions;
  requests: AccessRequestRecord[];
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

export const AccessManagementModal: React.FC<AccessManagementModalProps> = ({
  isOpen,
  onClose,
  user,
  myPermissions,
  requests,
  onUpdateUserAccess,
  onDeleteRequest,
  onSignOut,
}) => {
  const [drafts, setDrafts] = useState<Record<string, UserPermissions>>({});
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string>('');
  const [savedUid, setSavedUid] = useState<string | null>(null);

  useEffect(() => {
    const next: Record<string, UserPermissions> = {};
    for (const r of requests) {
      next[r.uid] = normalizePermissions(r.permissions);
    }
    setDrafts(next);
  }, [requests]);

  if (!isOpen) return null;

  const canManage = myPermissions.fullOwner || myPermissions.manageAccess;
  const canGrantFullOwner = isPrimaryOwnerEmail(user.email) || myPermissions.fullOwner;

  const pendingList = requests.filter((r) => r.status === 'pending');
  const approvedList = requests.filter((r) => r.status === 'approved');
  const rejectedList = requests.filter((r) => r.status === 'rejected');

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
                  {isBusy ? 'Сохранение...' : 'Одобрить доступ'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => handleApplyAccess(record, 'approved')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#D9165E] hover:bg-[#C01252] dark:bg-[#E11D67] dark:hover:bg-[#F02672] rounded-md disabled:opacity-50"
                >
                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  {isBusy ? 'Сохранение...' : 'Сохранить права'}
                </button>
              )}

              {record.status !== 'rejected' && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => handleApplyAccess(record, 'rejected')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-[#D4D4D8] bg-white dark:bg-[#23232A] border border-slate-300 dark:border-[#343440] rounded-md hover:bg-slate-50 dark:hover:bg-[#2D2D36] disabled:opacity-50"
                >
                  <UserX className="w-3.5 h-3.5" aria-hidden="true" />
                  {record.status === 'approved' ? 'Отозвать доступ' : 'Отклонить'}
                </button>
              )}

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
              {canManage ? 'Заявки и управление доступом' : 'Аккаунт и права доступа'}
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

        <div className="p-5 overflow-y-auto space-y-5">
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
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
