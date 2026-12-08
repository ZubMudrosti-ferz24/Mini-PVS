import React from 'react';
import { Moon, Sun } from 'lucide-react';
import type { ThemeMode } from '../types/legal';

export type NavTab = 'workbench' | 'laws' | 'archive' | 'rules';

interface TopBarProps {
  activeTab: NavTab;
  availableTabs: NavTab[];
  onSelectTab: (tab: NavTab) => void;
  onOpenAccessModal: () => void;
  canManageAccess: boolean;
  pendingCount: number;
  theme: ThemeMode;
  onToggleTheme: () => void;
}

const NAV_ITEMS: Array<{ id: NavTab; label: string }> = [
  { id: 'workbench', label: 'Анализ и акты' },
  { id: 'laws', label: 'База НПА' },
  { id: 'archive', label: 'Архив дел' },
  { id: 'rules', label: 'Регламент ТЗ' },
];

export const TopBar: React.FC<TopBarProps> = ({
  activeTab,
  availableTabs,
  onSelectTab,
  onOpenAccessModal,
  canManageAccess,
  pendingCount,
  theme,
  onToggleTheme,
}) => {
  const visibleItems = NAV_ITEMS.filter((item) => availableTabs.includes(item.id));
  const firstTab = visibleItems[0]?.id || 'workbench';

  const accessButtonLabel = canManageAccess
    ? pendingCount > 0
      ? `Заявки (${pendingCount})`
      : 'Доступ и заявки'
    : 'Аккаунт и права';

  return (
    <header className="sticky top-0 z-30 bg-white dark:bg-[#19191D] border-b border-slate-200 dark:border-[#2A2A32]">
      <div className="max-w-[1360px] mx-auto px-4 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-3 sm:gap-8">
        <button
          type="button"
          onClick={() => onSelectTab(firstTab)}
          className="font-display text-base sm:text-xl font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 text-left hover:text-[#D9165E] dark:hover:text-[#F43F85] transition-colors"
        >
          Верховный суд · Orlando
        </button>

        {visibleItems.length > 0 && (
          <nav
            aria-label="Основная навигация"
            className="hidden md:flex items-center gap-6"
          >
            {visibleItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectTab(item.id)}
                  className={`py-1.5 text-sm font-medium whitespace-nowrap shrink-0 border-b-2 transition-colors ${
                    active
                      ? 'border-[#D9165E] dark:border-[#E11D67] text-slate-900 dark:text-white'
                      : 'border-transparent text-slate-600 dark:text-[#A1A1AA] hover:text-slate-900 dark:hover:text-white hover:border-slate-300 dark:hover:border-[#3A3A46]'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>
        )}

        <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему'}
            title={theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}
            className="inline-flex items-center justify-center w-9 h-9 rounded-md border border-slate-200 dark:border-[#2E2E38] bg-slate-50 dark:bg-[#23232A] text-slate-700 dark:text-[#E4E4E7] hover:bg-slate-100 dark:hover:bg-[#2D2D36] transition-colors shrink-0"
          >
            {theme === 'dark' ? (
              <Sun className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Moon className="w-4 h-4" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            onClick={onOpenAccessModal}
            className="px-3 sm:px-4 py-2 text-xs sm:text-sm font-medium text-white bg-[#D9165E] hover:bg-[#C01252] dark:bg-[#E11D67] dark:hover:bg-[#F02672] rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            {accessButtonLabel}
          </button>
        </div>
      </div>

      {visibleItems.length > 0 && (
        <nav
          aria-label="Мобильная навигация"
          className="md:hidden flex items-center gap-4 px-4 py-2 border-t border-slate-100 dark:border-[#24242C] overflow-x-auto"
        >
          {visibleItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`text-xs font-medium whitespace-nowrap shrink-0 pb-1 border-b-2 ${
                  active
                    ? 'border-[#D9165E] dark:border-[#E11D67] text-slate-900 dark:text-white'
                    : 'border-transparent text-slate-600 dark:text-[#A1A1AA]'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
      )}
    </header>
  );
};
