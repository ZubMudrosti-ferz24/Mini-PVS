import React, { useEffect, useState } from 'react';
import { Check, FileUp, RotateCcw } from 'lucide-react';
import type { CharterConfig, CharterMode } from '../types/legal';
import { DEFAULT_CHARTER_BODY, DEFAULT_CHARTER_TITLE } from '../utils/defaultCharter';

interface RulesCharterViewProps {
  charter: CharterConfig;
  canEdit: boolean;
  onSaveCharter: (next: Omit<CharterConfig, 'updatedAtMs'>) => Promise<void>;
}

export const RulesCharterView: React.FC<RulesCharterViewProps> = ({
  charter,
  canEdit,
  onSaveCharter,
}) => {
  const isCustomActive = charter.mode !== 'default' && charter.content.trim().length > 0;

  const [selectedTab, setSelectedTab] = useState<'default' | 'custom'>(
    isCustomActive ? 'custom' : 'default',
  );
  const [customTitle, setCustomTitle] = useState(
    isCustomActive ? charter.title : '',
  );
  const [customContent, setCustomContent] = useState(
    isCustomActive ? charter.content : '',
  );
  const [customMode, setCustomMode] = useState<'custom_replace' | 'custom_append'>(
    charter.mode === 'custom_append' ? 'custom_append' : 'custom_replace',
  );

  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const activeCustom = charter.mode !== 'default' && charter.content.trim().length > 0;
    setSelectedTab(activeCustom ? 'custom' : 'default');
    if (activeCustom) {
      setCustomTitle(charter.title);
      setCustomContent(charter.content);
      setCustomMode(charter.mode === 'custom_append' ? 'custom_append' : 'custom_replace');
    }
  }, [charter]);

  const handleUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setCustomContent(text.slice(0, 80_000));
      if (!customTitle.trim()) {
        setCustomTitle(file.name.replace(/\.(txt|md)$/i, '').replace(/[_]+/g, ' '));
      }
      setSelectedTab('custom');
      setError('');
    } catch {
      setError('Не удалось прочитать файл. Используйте текстовый формат .txt или .md.');
    } finally {
      e.target.value = '';
    }
  };

  const handleSaveCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSavedNotice(false);

    if (customContent.trim().length < 20) {
      setError('Введите или загрузите текст ТЗ (минимум 20 символов).');
      return;
    }

    setSaving(true);
    try {
      await onSaveCharter({
        mode: customMode,
        title: customTitle.trim() || 'Пользовательское ТЗ',
        content: customContent.trim(),
      });
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось сохранить ТЗ.');
    } finally {
      setSaving(false);
    }
  };

  const handleResetToDefault = async () => {
    setError('');
    setSaving(true);
    try {
      await onSaveCharter({
        mode: 'default',
        title: DEFAULT_CHARTER_TITLE,
        content: '',
      });
      setSelectedTab('default');
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось сбросить ТЗ.');
    } finally {
      setSaving(false);
    }
  };

  const activeLabel =
    charter.mode === 'custom_replace' && charter.content.trim()
      ? `Активно своё ТЗ: ${charter.title} (замена)`
      : charter.mode === 'custom_append' && charter.content.trim()
      ? `Активно своё ТЗ: ${charter.title} (дополнение)`
      : `Активен базовый регламент: ${DEFAULT_CHARTER_TITLE}`;

  return (
    <section aria-label="Регламент ТЗ" className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-[#2A2A33]">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white">
            Регламент ТЗ
          </h1>
          <p className="text-sm text-slate-600 dark:text-[#A1A1AA] mt-1">
            {activeLabel}
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Выбор источника ТЗ"
          className="inline-flex max-w-full overflow-x-auto items-center p-1 bg-slate-100 dark:bg-[#141418] border border-slate-200 dark:border-[#2A2A33] rounded-lg self-start lg:self-auto"
        >
          <button
            type="button"
            role="tab"
            aria-selected={selectedTab === 'default'}
            onClick={() => setSelectedTab('default')}
            className={`px-3 py-1.5 text-xs sm:text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              selectedTab === 'default'
                ? 'bg-white dark:bg-[#272730] text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-[#A1A1AA] hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Стандартное ТЗ
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={selectedTab === 'custom'}
            onClick={() => setSelectedTab('custom')}
            className={`px-3 py-1.5 text-xs sm:text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              selectedTab === 'custom'
                ? 'bg-white dark:bg-[#272730] text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-[#A1A1AA] hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Своё ТЗ
          </button>
        </div>
      </div>

      {selectedTab === 'default' ? (
        <div className="bg-white dark:bg-[#1B1B20] border border-slate-200 dark:border-[#2A2A33] rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 bg-slate-50 dark:bg-gradient-to-r dark:from-[#C41455] dark:to-[#8E1043] border-b border-slate-200 dark:border-transparent flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-sm sm:text-base font-semibold text-slate-900 dark:text-white">
              {DEFAULT_CHARTER_TITLE}
            </h2>
            <div className="flex items-center gap-2">
              {isCustomActive && canEdit && (
                <button
                  type="button"
                  onClick={handleResetToDefault}
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white dark:bg-[#19191D]/90 text-slate-800 dark:text-white border border-slate-300 dark:border-white/20 rounded-md hover:bg-slate-100 dark:hover:bg-[#19191D] transition-colors whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  Сделать активным
                </button>
              )}
              {canEdit && (
                <button
                  type="button"
                  onClick={() => setSelectedTab('custom')}
                  className="px-3 py-1.5 text-xs font-medium bg-[#D9165E] hover:bg-[#C01252] dark:bg-[#141418]/85 dark:hover:bg-[#141418] text-white rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  Загрузить своё ТЗ
                </button>
              )}
            </div>
          </div>

          <pre className="p-5 text-sm leading-relaxed text-slate-700 dark:text-[#D4D4D8] whitespace-pre-wrap font-sans">
            {DEFAULT_CHARTER_BODY}
          </pre>
        </div>
      ) : (
        <form
          onSubmit={handleSaveCustom}
          noValidate
          className="bg-white dark:bg-[#1B1B20] border border-slate-200 dark:border-[#2A2A33] rounded-lg overflow-hidden"
        >
          <div className="px-5 py-3.5 bg-slate-50 dark:bg-gradient-to-r dark:from-[#C41455] dark:to-[#8E1043] border-b border-slate-200 dark:border-transparent flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-sm sm:text-base font-semibold text-slate-900 dark:text-white">
              Загрузка и настройка своего ТЗ
            </h2>
            {canEdit && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setCustomContent(DEFAULT_CHARTER_BODY);
                    if (!customTitle.trim()) setCustomTitle('Регламент ВС Orlando (своя редакция)');
                  }}
                  className="px-3 py-1.5 text-xs font-medium bg-white dark:bg-[#141418]/80 text-slate-700 dark:text-white border border-slate-300 dark:border-white/20 rounded-md hover:bg-slate-100 dark:hover:bg-[#141418] transition-colors whitespace-nowrap shrink-0"
                >
                  Вставить стандартное как шаблон
                </button>
                <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#D9165E] dark:bg-[#141418] text-white rounded-md hover:bg-[#C01252] dark:hover:bg-[#1f1f27] cursor-pointer transition-colors whitespace-nowrap shrink-0">
                  <FileUp className="w-3.5 h-3.5" aria-hidden="true" />
                  Загрузить .txt / .md
                  <input
                    type="file"
                    accept=".txt,.md,text/plain"
                    onChange={handleUploadFile}
                    className="sr-only"
                  />
                </label>
              </div>
            )}
          </div>

          <div className="p-5 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="tz-title"
                  className="block text-xs font-medium text-slate-700 dark:text-[#D4D4D8] mb-1.5"
                >
                  Название регламента
                </label>
                <input
                  id="tz-title"
                  type="text"
                  disabled={!canEdit}
                  value={customTitle}
                  onChange={(e) => setCustomTitle(e.target.value)}
                  placeholder="Например: Регламент Верховного суда Orlando"
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-[#131317] border border-slate-300 dark:border-[#2E2E38] rounded-md text-slate-900 dark:text-[#F3F4F6] placeholder:text-slate-400 dark:placeholder:text-[#71717A] focus:outline-none focus:ring-2 focus:ring-[#D9165E]/20 focus:border-[#D9165E] disabled:opacity-60"
                />
              </div>

              <div>
                <label
                  htmlFor="tz-mode"
                  className="block text-xs font-medium text-slate-700 dark:text-[#D4D4D8] mb-1.5"
                >
                  Способ применения
                </label>
                <select
                  id="tz-mode"
                  disabled={!canEdit}
                  value={customMode}
                  onChange={(e) =>
                    setCustomMode(e.target.value as Exclude<CharterMode, 'default'>)
                  }
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-[#131317] border border-slate-300 dark:border-[#2E2E38] rounded-md text-slate-900 dark:text-[#F3F4F6] focus:outline-none focus:ring-2 focus:ring-[#D9165E]/20 focus:border-[#D9165E] disabled:opacity-60"
                >
                  <option value="custom_replace">Заменить стандартный регламент</option>
                  <option value="custom_append">Дополнить стандартный регламент</option>
                </select>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label
                  htmlFor="tz-content"
                  className="text-xs font-medium text-slate-700 dark:text-[#D4D4D8]"
                >
                  Текст ТЗ *
                </label>
                <span className="text-xs font-mono-tabular text-slate-500 dark:text-[#9CA3AF]">
                  {customContent.length.toLocaleString('ru-RU')} симв.
                </span>
              </div>
              <textarea
                id="tz-content"
                rows={14}
                disabled={!canEdit}
                value={customContent}
                onChange={(e) => {
                  setCustomContent(e.target.value);
                  if (error) setError('');
                }}
                placeholder="Вставьте или загрузите текст вашего технического задания / регламента работы аналитика..."
                className="w-full px-3.5 py-2.5 text-sm leading-relaxed bg-white dark:bg-[#131317] border border-slate-300 dark:border-[#2E2E38] rounded-md text-slate-900 dark:text-[#F3F4F6] placeholder:text-slate-400 dark:placeholder:text-[#71717A] focus:outline-none focus:ring-2 focus:ring-[#D9165E]/20 focus:border-[#D9165E] resize-y disabled:opacity-60"
              />
            </div>

            {error && (
              <p
                role="alert"
                className="text-xs font-medium text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800/60 rounded-md px-3 py-2"
              >
                {error}
              </p>
            )}

            {!canEdit && (
              <p className="text-xs text-slate-500 dark:text-[#9CA3AF]">
                Изменение регламента доступно владельцу или редактору базы.
              </p>
            )}

            {canEdit && (
              <div className="pt-2 border-t border-slate-100 dark:border-[#272730] flex flex-wrap items-center justify-between gap-3">
                {isCustomActive ? (
                  <button
                    type="button"
                    onClick={handleResetToDefault}
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-[#D4D4D8] bg-white dark:bg-[#23232A] border border-slate-300 dark:border-[#343440] rounded-md hover:bg-slate-50 dark:hover:bg-[#2C2C36] transition-colors whitespace-nowrap shrink-0"
                  >
                    <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                    Сбросить на стандартное
                  </button>
                ) : (
                  <span />
                )}

                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-[#D9165E] hover:bg-[#C01252] dark:bg-[#E11D67] dark:hover:bg-[#F02672] rounded-md disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
                >
                  {savedNotice && <Check className="w-4 h-4" aria-hidden="true" />}
                  {savedNotice
                    ? 'ТЗ применено'
                    : saving
                    ? 'Сохранение...'
                    : 'Сохранить и применить ТЗ'}
                </button>
              </div>
            )}
          </div>
        </form>
      )}
    </section>
  );
};
