import React from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Check, Monitor, Palette, RefreshCw, Settings2, X } from 'lucide-react';
import type { ThemeMode } from '../types/legal';
import { UpdateChecker } from './UpdateChecker';

interface SettingsPanelProps {
  isOpen: boolean;
  onClose: () => void;
  theme: ThemeMode;
  onThemeChange: (theme: ThemeMode) => void;
  showUpdates: boolean;
  onOpenDevices: () => void;
}

const THEMES: Array<{
  id: ThemeMode;
  name: string;
  description: string;
  background: string;
  surface: string;
  accent: string;
  foreground: string;
}> = [
  { id: 'dark', name: 'Graphite', description: 'Сдержанная тёмная тема', background: '#111318', surface: '#252832', accent: '#e11d67', foreground: '#f8fafc' },
  { id: 'light', name: 'Daylight', description: 'Чистая светлая тема', background: '#f3f5f9', surface: '#ffffff', accent: '#d9165e', foreground: '#172033' },
  { id: 'ocean', name: 'Ocean', description: 'Холодные синие оттенки', background: '#0b1420', surface: '#172638', accent: '#38bdf8', foreground: '#e7f5ff' },
  { id: 'violet', name: 'Ultraviolet', description: 'Глубокий фиолетовый акцент', background: '#151020', surface: '#261d38', accent: '#a78bfa', foreground: '#f3edff' },
];

export const SettingsPanel: React.FC<SettingsPanelProps> = ({
  isOpen, onClose, theme, onThemeChange, showUpdates, onOpenDevices,
}) => (
  <AnimatePresence>
    {isOpen ? (
      <div className="fixed inset-0 z-[80]">
        <motion.button
          type="button"
          aria-label="Закрыть настройки"
          className="absolute inset-0 bg-black/55 backdrop-blur-[3px]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
        />
        <motion.aside
          role="dialog"
          aria-modal="true"
          aria-labelledby="settings-title"
          className="absolute right-0 top-0 flex h-full w-full max-w-[460px] flex-col border-l border-slate-200 bg-white shadow-2xl dark:border-white/10 dark:bg-[#171922] dark:text-slate-100"
          initial={{ x: 40, opacity: 0 }}
          animate={{ x: 0, opacity: 1 }}
          exit={{ x: 40, opacity: 0 }}
          transition={{ type: 'spring', damping: 28, stiffness: 280 }}
        >
          <div className="flex items-center justify-between border-b border-slate-200 px-6 py-5 dark:border-white/10">
            <div className="flex items-center gap-3">
              <div className="grid h-10 w-10 place-items-center rounded-xl bg-rose-500/10 text-rose-500 dark:text-rose-400">
                <Settings2 className="h-5 w-5" />
              </div>
              <div>
                <h2 id="settings-title" className="text-lg font-bold tracking-tight">Настройки</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">Персонализация Mini-PVS</p>
              </div>
            </div>
            <button type="button" onClick={onClose} aria-label="Закрыть" className="grid h-9 w-9 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-white/10 dark:hover:text-white">
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 space-y-7 overflow-y-auto px-6 py-6">
            <section>
              <div className="mb-3 flex items-center gap-2">
                <Palette className="h-4 w-4 text-[var(--app-accent)]" />
                <h3 className="text-sm font-semibold">Оформление</h3>
              </div>
              <p className="mb-4 text-xs leading-5 text-slate-500 dark:text-slate-400">Выбери внешний вид приложения. Изменения применяются сразу и сохраняются автоматически.</p>
              <div className="grid grid-cols-2 gap-3">
                {THEMES.map((item) => {
                  const selected = theme === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onThemeChange(item.id)}
                      aria-pressed={selected}
                      className={`group rounded-xl border p-2.5 text-left transition-all ${selected ? 'border-[var(--app-accent)] bg-[var(--app-accent-soft)] ring-1 ring-[var(--app-accent)]' : 'border-slate-200 hover:border-slate-300 dark:border-white/10 dark:hover:border-white/25'}`}
                    >
                      <div className="mb-2 flex h-[76px] overflow-hidden rounded-lg p-2" style={{ background: item.background }}>
                        <div className="flex w-full gap-2">
                          <div className="w-3 rounded-md opacity-80" style={{ background: item.surface }} />
                          <div className="flex flex-1 flex-col gap-2">
                            <div className="h-2 w-2/3 rounded-full" style={{ background: item.foreground, opacity: .8 }} />
                            <div className="flex flex-1 gap-1.5">
                              <div className="flex-1 rounded-md" style={{ background: item.surface }} />
                              <div className="w-1/3 rounded-md" style={{ background: item.accent }} />
                            </div>
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-semibold">{item.name}</span>
                        {selected ? <Check className="h-4 w-4 text-[var(--app-accent)]" /> : null}
                      </div>
                      <span className="mt-0.5 block text-[10px] text-slate-500 dark:text-slate-400">{item.description}</span>
                    </button>
                  );
                })}
              </div>
            </section>

            <section className="border-t border-slate-200 pt-6 dark:border-white/10">
              <div className="mb-2 flex items-center gap-2">
                <Monitor className="h-4 w-4 text-[var(--app-accent)]" />
                <h3 className="text-sm font-semibold">Устройства и сессии</h3>
              </div>
              <p className="mb-3 text-xs leading-5 text-slate-500 dark:text-slate-400">Просмотр активных входов и управление устройствами, на которых выполнен вход в аккаунт.</p>
              <button
                type="button"
                onClick={onOpenDevices}
                className="flex w-full items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-100 dark:border-white/10 dark:bg-white/[.035] dark:text-slate-100 dark:hover:bg-white/[.07]"
              >
                <span>Открыть список устройств</span>
                <Monitor className="h-4 w-4 text-[var(--app-accent)]" />
              </button>
            </section>

            {showUpdates ? (
              <section className="border-t border-slate-200 pt-6 dark:border-white/10">
                <div className="mb-2 flex items-center gap-2">
                  <RefreshCw className="h-4 w-4 text-[var(--app-accent)]" />
                  <h3 className="text-sm font-semibold">Обновления</h3>
                </div>
                <p className="mb-4 text-xs leading-5 text-slate-500 dark:text-slate-400">Проверь наличие новой версии Mini-PVS и посмотри статус установленной версии.</p>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-white/10 dark:bg-white/[.035]">
                  <UpdateChecker />
                </div>
                <p className="mt-2 text-[11px] leading-5 text-slate-500 dark:text-slate-400">Если доступна новая версия, приложение откроет страницу официального релиза для установки.</p>
              </section>
            ) : null}
          </div>
          <div className="border-t border-slate-200 px-6 py-4 text-[11px] text-slate-500 dark:border-white/10 dark:text-slate-400">
            Настройки сохраняются на этом устройстве.
          </div>
        </motion.aside>
      </div>
    ) : null}
  </AnimatePresence>
);
