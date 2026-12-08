import React, { useState } from 'react';
import { ArrowUpRight, Copy, Trash2 } from 'lucide-react';
import type { AnalysisMode, LegalCaseRecord } from '../types/legal';

interface CaseArchiveProps {
  cases: LegalCaseRecord[];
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
  onOpenCase,
  onDeleteCase,
}) => {
  const [search, setSearch] = useState('');
  const [modeFilter, setModeFilter] = useState<string>('all');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const filtered = cases.filter((c) => {
    const matchesMode = modeFilter === 'all' || c.mode === modeFilter;
    const q = search.trim().toLowerCase();
    const matchesSearch =
      !q ||
      c.title.toLowerCase().includes(q) ||
      c.inputFacts.toLowerCase().includes(q) ||
      c.outputMarkdown.toLowerCase().includes(q);
    return matchesMode && matchesSearch;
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
      <div className="pb-4 border-b border-slate-200">
        <h1 className="font-display text-2xl sm:text-3xl font-bold text-slate-900">
          Архив дел и документов
        </h1>
        <p className="text-sm text-slate-600 mt-1">
          Сохранённые заключения, проверки и проекты судебных актов Верховного суда штата San Andreas (Orlando).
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
            className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:border-slate-900"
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
            className="w-full sm:w-auto px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:border-slate-900"
          >
            <option value="all">Все типы записей</option>
            <option value="analysis">Правовой анализ</option>
            <option value="document">Проекты судебных актов</option>
            <option value="consultation">Консультации по тексту</option>
          </select>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-lg p-10 text-center">
          <p className="text-sm text-slate-700">
            {cases.length === 0
              ? 'Архив пока пуст. Сформируйте заключение во вкладке «Анализ и акты» и сохраните его.'
              : 'По вашему запросу записи не найдены.'}
          </p>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-200">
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
                className="p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 transition-colors"
              >
                <div className="min-w-0">
                  <div className="text-base font-semibold text-slate-900 truncate">
                    {item.title}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-600">
                    <span className="font-medium text-slate-800">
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
                    onClick={() => onOpenCase(item)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 whitespace-nowrap shrink-0"
                  >
                    Открыть
                    <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCopy(item)}
                    aria-label={`Скопировать текст «${item.title}»`}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
                  >
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    {copiedId === item.id ? 'Скопировано' : 'Копия'}
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteCase(item.id)}
                    aria-label={`Удалить запись «${item.title}»`}
                    className="p-1.5 text-slate-500 hover:text-red-700 border border-slate-200 rounded-md hover:border-red-200 transition-colors"
                  >
                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
