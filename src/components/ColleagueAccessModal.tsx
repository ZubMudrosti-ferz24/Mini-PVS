import React, { useState } from 'react';
import { Check, Copy, Link2, LogIn, LogOut, Trash2, X } from 'lucide-react';
import type { User } from 'firebase/auth';
import type { ChamberInvite, ChamberMember } from '../types/legal';
import type { ChamberSummary } from '../services/chamberService';

interface ColleagueAccessModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: User | null;
  chamber: ChamberSummary | null;
  members: ChamberMember[];
  invites: ChamberInvite[];
  authError: string;
  onSignIn: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onCreateInvite: (invitedEmail: string, role: 'editor' | 'analyst') => Promise<ChamberInvite>;
  onRevokeInvite: (inviteId: string) => Promise<void>;
}

const ROLE_LABELS: Record<string, string> = {
  owner: 'Владелец (Председатель)',
  editor: 'Редактор (законы + запросы)',
  analyst: 'Аналитик (только запросы и просмотр)',
};

export const ColleagueAccessModal: React.FC<ColleagueAccessModalProps> = ({
  isOpen,
  onClose,
  user,
  chamber,
  members,
  invites,
  authError,
  onSignIn,
  onSignOut,
  onCreateInvite,
  onRevokeInvite,
}) => {
  const [invitedEmail, setInvitedEmail] = useState('');
  const [role, setRole] = useState<'editor' | 'analyst'>('editor');
  const [creating, setCreating] = useState(false);
  const [inviteError, setInviteError] = useState('');
  const [copiedInviteId, setCopiedInviteId] = useState<string | null>(null);

  if (!isOpen) return null;

  const canManage = chamber?.myRole === 'owner';

  const buildInviteUrl = (inviteId: string) => {
    if (!chamber) return '';
    const url = new URL(window.location.origin + window.location.pathname);
    url.searchParams.set('chamber', chamber.id);
    url.searchParams.set('invite', inviteId);
    return url.toString();
  };

  const handleCopyInvite = async (inviteId: string) => {
    const link = buildInviteUrl(inviteId);
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopiedInviteId(inviteId);
      setTimeout(() => setCopiedInviteId(null), 2000);
    } catch {
      // ignored
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setInviteError('');
    setCreating(true);
    try {
      const created = await onCreateInvite(invitedEmail.trim() || '*', role);
      setInvitedEmail('');
      await handleCopyInvite(created.id);
    } catch (err) {
      setInviteError(err instanceof Error ? err.message : 'Не удалось создать приглашение.');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="access-modal-title"
      className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
    >
      <div className="bg-white border border-slate-200 rounded-lg max-w-xl w-full max-h-[88vh] flex flex-col">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h2 id="access-modal-title" className="font-display text-xl font-bold text-slate-900">
              Облачная синхронизация и доступ коллеги
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              {user
                ? 'Подключена общая база Firebase Firestore'
                : 'Сейчас активен локальный стенд в памяти браузера'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть окно доступа"
            className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-5">
          {authError && (
            <div role="alert" className="p-3 bg-red-50 border border-red-200 rounded-md text-xs text-red-800">
              {authError}
            </div>
          )}

          {!user ? (
            <div className="space-y-4">
              <p className="text-sm text-slate-700 leading-relaxed">
                Чтобы ваш друг мог заходить по ссылке и видеть те же самые загруженные законы, редакции и архив дел, войдите через Google. После входа вы сможете создать пригласительную ссылку для коллеги.
              </p>
              <button
                type="button"
                onClick={onSignIn}
                className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors"
              >
                <LogIn className="w-4 h-4" aria-hidden="true" />
                Войти через Google
              </button>
            </div>
          ) : (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200">
                <div className="text-sm">
                  <div className="font-semibold text-slate-900">
                    {user.displayName || user.email}
                  </div>
                  <div className="text-xs text-slate-600 mt-0.5">
                    {user.email} · {chamber ? ROLE_LABELS[chamber.myRole] : 'Подключение...'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onSignOut}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
                >
                  <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                  Выйти
                </button>
              </div>

              {/* Members Roster */}
              <div>
                <h3 className="text-sm font-semibold text-slate-900 mb-2">
                  Участники общей базы ({members.length})
                </h3>
                <div className="border border-slate-200 rounded-md divide-y divide-slate-100">
                  {members.map((m) => (
                    <div key={m.uid} className="px-3.5 py-2.5 flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-900">{m.displayName}</span>
                      <span className="text-slate-600">{ROLE_LABELS[m.role] || m.role}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Invite Generator (Owner Only) */}
              {canManage && (
                <div className="space-y-3 pt-2 border-t border-slate-200">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Пригласить друга (коллегу)
                  </h3>
                  <form onSubmit={handleCreate} className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="invite-email" className="block text-xs font-medium text-slate-700 mb-1">
                          Google-почта друга (или пусто для ссылки)
                        </label>
                        <input
                          id="invite-email"
                          type="text"
                          value={invitedEmail}
                          onChange={(e) => setInvitedEmail(e.target.value)}
                          placeholder="friend@gmail.com или пусто"
                          className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-slate-900"
                        />
                      </div>
                      <div>
                        <label htmlFor="invite-role" className="block text-xs font-medium text-slate-700 mb-1">
                          Права доступа
                        </label>
                        <select
                          id="invite-role"
                          value={role}
                          onChange={(e) => setRole(e.target.value as 'editor' | 'analyst')}
                          className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:border-slate-900"
                        >
                          <option value="editor">Редактор (законы + запросы)</option>
                          <option value="analyst">Аналитик (только запросы)</option>
                        </select>
                      </div>
                    </div>

                    {inviteError && (
                      <p role="alert" className="text-xs text-red-700">
                        {inviteError}
                      </p>
                    )}

                    <button
                      type="submit"
                      disabled={creating}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50"
                    >
                      <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
                      {creating ? 'Создание...' : 'Создать и скопировать ссылку'}
                    </button>
                  </form>

                  {invites.length > 0 && (
                    <div className="border border-slate-200 rounded-md divide-y divide-slate-100 mt-3">
                      {invites.map((inv) => (
                        <div key={inv.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
                          <div className="min-w-0">
                            <div className="font-medium text-slate-900 truncate">
                              {inv.invitedEmail === '*' ? 'Доступ по ссылке (любой Google-аккаунт)' : inv.invitedEmail}
                            </div>
                            <div className="text-slate-500">
                              {ROLE_LABELS[inv.role]} · {inv.active ? 'Активно' : 'Отключено'}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleCopyInvite(inv.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-50"
                            >
                              {copiedInviteId === inv.id ? (
                                <Check className="w-3 h-3 text-emerald-700" aria-hidden="true" />
                              ) : (
                                <Copy className="w-3 h-3" aria-hidden="true" />
                              )}
                              {copiedInviteId === inv.id ? 'Скопировано' : 'Ссылка'}
                            </button>
                            <button
                              type="button"
                              onClick={() => onRevokeInvite(inv.id)}
                              aria-label="Отозвать приглашение"
                              className="p-1 text-slate-500 hover:text-red-700"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
