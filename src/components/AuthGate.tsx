import React from 'react';
import { Clock, LogIn, LogOut, Moon, RefreshCw, ShieldAlert, Sun } from 'lucide-react';
import type { AccessStatus, ThemeMode } from '../types/legal';

interface AuthGateProps {
  loading: boolean;
  isSignedIn: boolean;
  userEmail: string | null;
  accessStatus: AccessStatus | null;
  authError: string;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onSignIn: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onRefreshStatus: () => Promise<void>;
}

export const AuthGate: React.FC<AuthGateProps> = ({
  loading,
  isSignedIn,
  userEmail,
  accessStatus,
  authError,
  theme,
  onToggleTheme,
  onSignIn,
  onSignOut,
  onRefreshStatus,
}) => {
  const isRejected = isSignedIn && accessStatus === 'rejected';
  const isBlocked = isSignedIn && accessStatus === 'blocked';
  const isPending = isSignedIn && (!accessStatus || accessStatus === 'pending');

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-[#121215] text-slate-900 dark:text-[#F3F4F6] transition-colors">
      <div className="flex items-center justify-end px-4 sm:px-6 pt-4">
        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={theme === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему'}
          title={theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}
          className="inline-flex items-center justify-center w-9 h-9 rounded-md border border-slate-200 dark:border-[#2E2E38] bg-white dark:bg-[#1B1B20] text-slate-700 dark:text-[#E4E4E7] hover:bg-slate-100 dark:hover:bg-[#23232A] transition-colors"
        >
          {theme === 'dark' ? (
            <Sun className="w-4 h-4" aria-hidden="true" />
          ) : (
            <Moon className="w-4 h-4" aria-hidden="true" />
          )}
        </button>
      </div>

      <main className="flex-1 flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-md bg-white dark:bg-[#1B1B20] border border-slate-200 dark:border-[#2A2A33] rounded-lg p-6 sm:p-8 space-y-6">
          <div className="space-y-2">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Рабочий портал
            </h1>
            {!isSignedIn ? (
              <p className="text-sm text-slate-600 dark:text-[#A1A1AA] leading-relaxed">
                Закрытый раздел. Для входа используйте авторизацию через аккаунт Google.
              </p>
            ) : isRejected || isBlocked ? (
              <p className="text-sm text-slate-600 dark:text-[#A1A1AA] leading-relaxed">
                {isBlocked ? 'Доступ к учётной записи заблокирован владельцем.' : 'Доступ для вашей учётной записи ограничен администратором.'}
              </p>
            ) : (
              <p className="text-sm text-slate-600 dark:text-[#A1A1AA] leading-relaxed">
                Заявка отправлена автоматически. Доступ откроется после подтверждения владельцем.
              </p>
            )}
          </div>

          {authError && (
            <div
              role="alert"
              className="p-3 bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800/60 rounded-md text-xs text-red-800 dark:text-red-300"
            >
              {authError}
            </div>
          )}

          {loading ? (
            <div className="py-3 text-sm text-slate-500 dark:text-[#9CA3AF]" aria-live="polite">
              Проверка доступа...
            </div>
          ) : !isSignedIn ? (
            <button
              type="button"
              onClick={onSignIn}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-[#D9165E] hover:bg-[#C01252] dark:bg-[#E11D67] dark:hover:bg-[#F02672] rounded-md transition-colors"
            >
              <LogIn className="w-4 h-4" aria-hidden="true" />
              Войти через Google
            </button>
          ) : (
            <div className="space-y-4">
              <div className="p-4 rounded-md bg-slate-50 dark:bg-[#131317] border border-slate-200 dark:border-[#2E2E38] space-y-2">
                <div className="flex items-center gap-2 text-sm font-medium text-slate-900 dark:text-white">
                  {isRejected || isBlocked ? (
                    <>
                      <ShieldAlert className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" aria-hidden="true" />
                      <span>Доступ закрыт</span>
                    </>
                  ) : isPending ? (
                    <>
                      <Clock className="w-4 h-4 text-[#D9165E] dark:text-[#F43F85] shrink-0" aria-hidden="true" />
                      <span>Ожидает подтверждения доступа</span>
                    </>
                  ) : null}
                </div>
                {userEmail && (
                  <div className="text-xs text-slate-600 dark:text-[#9CA3AF] break-all">
                    Учётная запись: {userEmail}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={onRefreshStatus}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#D9165E] hover:bg-[#C01252] dark:bg-[#E11D67] dark:hover:bg-[#F02672] rounded-md transition-colors whitespace-nowrap"
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  Обновить статус
                </button>
                <button
                  type="button"
                  onClick={onSignOut}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-[#D4D4D8] bg-white dark:bg-[#23232A] border border-slate-300 dark:border-[#343440] rounded-md hover:bg-slate-50 dark:hover:bg-[#2D2D36] transition-colors whitespace-nowrap"
                >
                  <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                  Выйти
                </button>
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
};
