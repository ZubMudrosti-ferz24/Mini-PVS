import React, { useState } from 'react';
import { ArrowUpRight, Copy, Pin, Trash2 } from 'lucide-react';
import type { AnalysisMode, LegalCaseRecord } from '../types/legal';

interface CaseArchiveProps {
  cases: LegalCaseRecord[];
  currentUserId: string;
  canAnalyze: boolean;
  canEditArchive: boolean;
  onOpenCase: (record: LegalCaseRecord) => void;
  onDeleteCase: (caseId: string) => Promise<void>;
}

const MODE_LABELS: Record<AnalysisMode, string> = {
  analysis: 'Правовой анализ',
  document: 'Проект акта',
  consultation: 'Консультация',
};

export const CaseArchive: React.FC<CaseArchiveProps> = ({
  cases,
  currentUserId,
  canAnalyze,
  canEditArchive,
  onOpenCase,
  onDeleteCase,
}) => {
  const [search, setSearch] = useState('');
  const [modeFilter, setModeFilter] = useState<string>('all');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const pinStorageKey = 'pvs_pinned_cases_' + currentUserId;
  const [pinnedIds, setPinnedIds] = useState<string[]>(() => {
    try {
      const stored = localStorage.getItem(pinStorageKey);
      const parsed = stored ? JSON.parse(stored) : [];
      return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
    } catch {
      return [];
    }
  });

  React.useEffect(() => {
    try {
      localStorage.setItem(pinStorageKey, JSON.stringify(pinnedIds));
    } catch {
      // Pinning remains available for the current session if storage is unavailable.
    }
  }, [pinStorageKey, pinnedIds]);

  const handleTogglePin = (caseId: string) => {
    setPinnedIds((prev) =>
      prev.includes(caseId) ? prev.filter((id) => id !== caseId) : [...prev, caseId],
    );
  };

  const filtered = cases.filter((c) => {
    const matchesMode = modeFilter === 'all' || c.mode === modeFilter;
    const q = search.trim().toLowerCase();
    const matchesSearch =
      !q ||
      c.title.toLowerCase().includes(q) ||
      c.inputFacts.toLowerCase().includes(q) ||
      c.outputMarkdown.toLowerCase().includes(q);
    return matchesMode && matchesSearch;
  }).sort((left, right) => {
    const pinOrder = Number(pinnedIds.includes(right.id)) - Number(pinnedIds.includes(left.id));
    return pinOrder || right.updatedAtMs - left.updatedAtMs;
  });

  const handleCopy = async (item: LegalCaseRecord) => {
    try {
      await navigator.clipboard.writeText(item.outputMarkdown);
      setCopiedId(item.id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // ignored
    }
  };

  return (
    <section aria-label="Архив судебных дел и заключений" className="space-y-6">
      <div className="pb-4 border-b border-slate-200 dark:border-[#2A2A33]">
        <h1 className="font-display text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white">
          Архив дел и документов
        </h1>
        <p className="text-sm text-slate-600 dark:text-[#A1A1AA] mt-1">
          Сохранённые заключения, проверки и проекты судебных актов (Orlando).
        </p>
      </div>

      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
        <div className="flex-1">
          <label htmlFor="archive-search" className="sr-only">
            Поиск по архиву дел
          </label>
          <input
            id="archive-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Поиск по названию дела, фабуле или тексту заключения..."
            className="w-full px-3.5 py-2 text-sm bg-white dark:bg-[#1B1B20] border border-slate-300 dark:border-[#2E2E38] rounded-md text-slate-900 dark:text-[#F3F4F6] placeholder:text-slate-400 dark:placeholder:text-[#71717A] focus:outline-none focus:border-[#D9165E]"
          />
        </div>
        <div>
          <label htmlFor="archive-mode-filter" className="sr-only">
            Фильтр по типу работы
          </label>
          <select
            id="archive-mode-filter"
            value={modeFilter}
            onChange={(e) => setModeFilter(e.target.value)}
            className="w-full sm:w-auto px-3 py-2 text-sm bg-white dark:bg-[#1B1B20] border border-slate-300 dark:border-[#2E2E38] rounded-md text-slate-900 dark:text-[#F3F4F6] focus:outline-none focus:border-[#D9165E]"
          >
            <option value="all">Все типы записей</option>
            <option value="analysis">Правовой анализ</option>
            <option value="document">Проекты судебных актов</option>
            <option value="consultation">Консультации по тексту</option>
          </select>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="bg-white dark:bg-[#1B1B20] border border-slate-200 dark:border-[#2A2A33] rounded-lg p-10 text-center">
          <p className="text-sm text-slate-700 dark:text-[#A1A1AA]">
            {cases.length === 0
              ? 'Архив пока пуст. Сформируйте заключение во вкладке «Анализ и акты» и сохраните его.'
              : 'По вашему запросу записи не найдены.'}
          </p>
        </div>
      ) : (
        <div className="bg-white dark:bg-[#1B1B20] border border-slate-200 dark:border-[#2A2A33] rounded-lg divide-y divide-slate-200 dark:divide-[#2A2A33]">
          {filtered.map((item) => {
            const dateStr = new Date(item.updatedAtMs).toLocaleString('ru-RU', {
              day: '2-digit',
              month: '2-digit',
              year: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            });
            return (
              <div
                key={item.id}
                className="p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 dark:hover:bg-[#222229] transition-colors"
              >
                <div className="min-w-0">
                  <div className="text-base font-semibold text-slate-900 dark:text-white truncate">
                    {item.title}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-600 dark:text-[#9CA3AF]">
                    <span className="font-medium text-slate-800 dark:text-[#E4E4E7]">
                      {MODE_LABELS[item.mode]}
                    </span>
                    {item.documentType && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{item.documentType}</span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span>Автор: {item.authorName}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-tabular">{dateStr}</span>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleTogglePin(item.id)}
                    aria-pressed={pinnedIds.includes(item.id)}
                    aria-label={pinnedIds.includes(item.id) ? "Открепить диалог «" + item.title + "»" : "Закрепить диалог «" + item.title + "»"}
                    title={pinnedIds.includes(item.id) ? "Открепить диалог" : "Закрепить диалог"}
                    className={pinnedIds.includes(item.id)
                      ? "inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border whitespace-nowrap shrink-0 transition-colors text-[#D9165E] dark:text-[#F43F85] bg-pink-50 dark:bg-[#321724] border-pink-200 dark:border-[#5A263C]"
                      : "inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border whitespace-nowrap shrink-0 transition-colors text-slate-700 dark:text-[#D4D4D8] bg-white dark:bg-[#23232A] border-slate-300 dark:border-[#343440] hover:bg-slate-50 dark:hover:bg-[#2D2D36]"}
                  >
                    <Pin className="w-3.5 h-3.5" aria-hidden="true" />
                    {pinnedIds.includes(item.id) ? 'Закреплено' : 'Закрепить'}
                  </button>
                  {canAnalyze && (
                    <button
                      type="button"
                      onClick={() => onOpenCase(item)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#D9165E] hover:bg-[#C01252] dark:bg-[#E11D67] dark:hover:bg-[#F02672] rounded-md whitespace-nowrap shrink-0"
                    >
                      Открыть
                      <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleCopy(item)}
                    aria-label={`Скопировать текст «${item.title}»`}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-[#D4D4D8] bg-white dark:bg-[#23232A] border border-slate-300 dark:border-[#343440] rounded-md hover:bg-slate-50 dark:hover:bg-[#2D2D36] whitespace-nowrap shrink-0"
                  >
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    {copiedId === item.id ? 'Скопировано' : 'Копия'}
                  </button>
                  {canEditArchive && (
                    <button
                      type="button"
                      onClick={() => onDeleteCase(item.id)}
                      aria-label={`Удалить запись «${item.title}»`}
                      className="p-1.5 text-slate-500 dark:text-[#9CA3AF] hover:text-red-700 dark:hover:text-red-400 border border-slate-200 dark:border-[#343440] rounded-md hover:border-red-200 dark:hover:border-red-800/60 transition-colors"
                    >
                      <Trash2 className="w-4 h-4" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
