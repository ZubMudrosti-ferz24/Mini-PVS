import React, { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Eye, FileUp, Pencil, Plus, Trash2, X } from 'lucide-react';
import {
  EDITION_STATUS_LABELS,
  HIERARCHY_LABELS,
  HIERARCHY_LEVELS,
  type EditionStatus,
  type HierarchyLevel,
  type LawAct,
} from '../types/legal';
import { diagnoseAct, type ActDiagnostics } from '../utils/legalDiagnostics';

interface LegislationRegistryProps {
  acts: LawAct[];
  canEdit: boolean;
  onSaveAct: (input: {
    id?: string;
    title: string;
    shortCode: string;
    hierarchyLevel: HierarchyLevel;
    editionDate: string;
    effectiveFrom?: string;
    effectiveTo?: string;
    effectiveSource?: string;
    editionStatus: EditionStatus;
    fullText: string;
  }) => Promise<void>;
  onDeleteAct: (actId: string) => Promise<void>;
}

export const LegislationRegistry: React.FC<LegislationRegistryProps> = ({
  acts,
  canEdit,
  onSaveAct,
  onDeleteAct,
}) => {
  const [search, setSearch] = useState('');
  const [hierarchyFilter, setHierarchyFilter] = useState<string>('all');
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [inspectedAct, setInspectedAct] = useState<LawAct | null>(null);

  const [title, setTitle] = useState('');
  const [shortCode, setShortCode] = useState('');
  const [hierarchyLevel, setHierarchyLevel] = useState<HierarchyLevel>(3);
  const [editionDate, setEditionDate] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState('');
  const [effectiveTo, setEffectiveTo] = useState('');
  const [effectiveSource, setEffectiveSource] = useState('');
  const [editionStatus, setEditionStatus] = useState<EditionStatus>('active');
  const [fullText, setFullText] = useState('');
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Диагностика разбора на статьи считается один раз на набор актов (разбор тяжёлый для больших текстов)
  const diagnosticsByAct = useMemo(() => {
    const map = new Map<string, ActDiagnostics>();
    for (const act of acts) {
      try {
        map.set(act.id, diagnoseAct(act));
      } catch {
        // диагностика не должна ломать экран законодательства
      }
    }
    return map;
  }, [acts]);

  const filteredActs = acts.filter((act) => {
    const matchesHierarchy =
      hierarchyFilter === 'all' || String(act.hierarchyLevel) === hierarchyFilter;
    const q = search.trim().toLowerCase();
    const matchesSearch =
      !q ||
      act.title.toLowerCase().includes(q) ||
      act.shortCode.toLowerCase().includes(q) ||
      act.fullText.toLowerCase().includes(q);
    return matchesHierarchy && matchesSearch;
  });

  const openNewForm = () => {
    setEditingId(undefined);
    setTitle('');
    setShortCode('');
    setHierarchyLevel(3);
    setEditionDate(new Date().toISOString().slice(0, 10));
    setEffectiveFrom('');
    setEffectiveTo('');
    setEffectiveSource('');
    setEditionStatus('active');
    setFullText('');
    setFormError('');
    setShowForm(true);
  };

  const openEditForm = (act: LawAct) => {
    setEditingId(act.id);
    setTitle(act.title);
    setShortCode(act.shortCode);
    setHierarchyLevel(act.hierarchyLevel);
    setEditionDate(act.editionDate);
    setEffectiveFrom(act.effectiveFrom || '');
    setEffectiveTo(act.effectiveTo || '');
    setEffectiveSource(act.effectiveSource || '');
    setEditionStatus(act.editionStatus);
    setFullText(act.fullText);
    setFormError('');
    setShowForm(true);
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      setFullText(content);
      if (!title.trim()) {
        const cleanName = file.name.replace(/\.(txt|md)$/i, '').replace(/[_]+/g, ' ');
        setTitle(cleanName);
      }
      if (!shortCode.trim()) {
        const words = file.name.replace(/\.(txt|md)$/i, '').split(/[\s_]+/);
        const acronym = words
          .filter((w) => w.length > 2)
          .slice(0, 3)
          .map((w) => w[0].toUpperCase())
          .join('');
        setShortCode(acronym || 'НПА');
      }
      setFormError('');
    } catch {
      setFormError('Не удалось прочитать файл. Используйте текстовый формат .txt или .md.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');

    if (title.trim().length < 2) {
      setFormError('Укажите полное название нормативного акта.');
      return;
    }
    if (shortCode.trim().length < 1) {
      setFormError('Укажите краткое обозначение акта (например, УК SA).');
      return;
    }
    if (fullText.trim().length < 20) {
      setFormError('Вставьте или загрузите текст нормативного акта (минимум 20 символов).');
      return;
    }
    if (effectiveTo && !effectiveFrom) {
      setFormError('Нельзя указать дату окончания действия без даты вступления редакции в силу.');
      return;
    }
    if (effectiveFrom && effectiveSource.trim().length < 5) {
      setFormError('Укажите источник, подтверждающий дату вступления редакции в силу (минимум 5 символов).');
      return;
    }
    if (effectiveFrom && effectiveTo && effectiveTo < effectiveFrom) {
      setFormError('Дата окончания действия не может быть раньше даты вступления редакции в силу.');
      return;
    }

    setSubmitting(true);
    try {
      await onSaveAct({
        id: editingId,
        title: title.trim(),
        shortCode: shortCode.trim(),
        hierarchyLevel,
        editionDate: editionDate.trim() || 'Не указана',
        effectiveFrom: effectiveFrom || undefined,
        effectiveTo: effectiveTo || undefined,
        effectiveSource: effectiveSource.trim() || undefined,
        editionStatus,
        fullText: fullText.trim(),
      });
      setShowForm(false);
      setEditingId(undefined);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Ошибка сохранения акта.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section aria-label="Реестр нормативно-правовых актов" className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-[#2A2A33]">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white">
            База законодательства (Orlando)
          </h1>
          <p className="text-sm text-slate-600 dark:text-[#A1A1AA] mt-1">
            Кодексы, законы и постановления с иерархией и редакциями. Разбивка по статьям автоматическая.
          </p>
        </div>

        {canEdit && (
          <button
            type="button"
            onClick={openNewForm}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#D9165E] hover:bg-[#C01252] dark:bg-[#E11D67] dark:hover:bg-[#F02672] rounded-md transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            Добавить акт
          </button>
        )}
      </div>

      {/* Upload / Edit Form Panel */}
      {showForm && (
        <form
          onSubmit={handleSubmit}
          noValidate
          className="bg-white dark:bg-[#1B1B20] border border-slate-200 dark:border-[#2A2A33] rounded-lg p-5 space-y-4"
        >
          <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-[#272730]">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              {editingId ? 'Редактирование нормативного акта' : 'Загрузка нового нормативного акта'}
            </h2>
            <button
              type="button"
              onClick={() => setShowForm(false)}
              aria-label="Закрыть форму акта"
              className="p-1.5 text-slate-500 dark:text-[#A1A1AA] hover:text-slate-900 dark:hover:text-white rounded-md"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="lg:col-span-2">
              <label htmlFor="act-title" className="block text-xs font-medium text-slate-700 dark:text-[#D4D4D8] mb-1.5">
                Полное название акта *
              </label>
              <input
                id="act-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Уголовный кодекс штата San Andreas"
                className="w-full px-3 py-2 text-sm bg-white dark:bg-[#131317] border border-slate-300 dark:border-[#2E2E38] rounded-md text-slate-900 dark:text-[#F3F4F6] placeholder:text-slate-400 dark:placeholder:text-[#71717A] focus:outline-none focus:border-[#D9165E]"
              />
            </div>

            <div>
              <label htmlFor="act-code" className="block text-xs font-medium text-slate-700 dark:text-[#D4D4D8] mb-1.5">
                Краткий шифр *
              </label>
              <input
                id="act-code"
                type="text"
                value={shortCode}
                onChange={(e) => setShortCode(e.target.value)}
                placeholder="УК SA"
                className="w-full px-3 py-2 text-sm bg-white dark:bg-[#131317] border border-slate-300 dark:border-[#2E2E38] rounded-md text-slate-900 dark:text-[#F3F4F6] placeholder:text-slate-400 dark:placeholder:text-[#71717A] focus:outline-none focus:border-[#D9165E]"
              />
            </div>

            <div>
              <label htmlFor="act-date" className="block text-xs font-medium text-slate-700 dark:text-[#D4D4D8] mb-1.5">
                Дата редакции
              </label>
              <input
                id="act-date"
                type="text"
                value={editionDate}
                onChange={(e) => setEditionDate(e.target.value)}
                placeholder="2026-12-01"
                className="w-full px-3 py-2 text-sm bg-white dark:bg-[#131317] border border-slate-300 dark:border-[#2E2E38] rounded-md text-slate-900 dark:text-[#F3F4F6] placeholder:text-slate-400 dark:placeholder:text-[#71717A] focus:outline-none focus:border-[#D9165E]"
              />
            </div>

            <div>
              <label htmlFor="act-effective-from" className="block text-xs font-medium text-slate-700 dark:text-[#D4D4D8] mb-1.5">
                Действует с (подтверждённая дата)
              </label>
              <input
                id="act-effective-from"
                type="date"
                value={effectiveFrom}
                onChange={(e) => setEffectiveFrom(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white dark:bg-[#131317] border border-slate-300 dark:border-[#2E2E38] rounded-md text-slate-900 dark:text-[#F3F4F6] focus:outline-none focus:border-[#D9165E]"
              />
            </div>

            <div>
              <label htmlFor="act-effective-to" className="block text-xs font-medium text-slate-700 dark:text-[#D4D4D8] mb-1.5">
                Действует по (включительно)
              </label>
              <input
                id="act-effective-to"
                type="date"
                value={effectiveTo}
                min={effectiveFrom || undefined}
                onChange={(e) => setEffectiveTo(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white dark:bg-[#131317] border border-slate-300 dark:border-[#2E2E38] rounded-md text-slate-900 dark:text-[#F3F4F6] focus:outline-none focus:border-[#D9165E]"
              />
            </div>

            <div className="lg:col-span-4">
              <label htmlFor="act-effective-source" className="block text-xs font-medium text-slate-700 dark:text-[#D4D4D8] mb-1.5">
                Источник дат действия редакции
              </label>
              <input
                id="act-effective-source"
                type="text"
                value={effectiveSource}
                onChange={(e) => setEffectiveSource(e.target.value)}
                placeholder="Официальная публикация, акт о внесении изменений, пункт о вступлении в силу или URL"
                maxLength={500}
                className="w-full px-3 py-2 text-sm bg-white dark:bg-[#131317] border border-slate-300 dark:border-[#2E2E38] rounded-md text-slate-900 dark:text-[#F3F4F6] placeholder:text-slate-400 dark:placeholder:text-[#71717A] focus:outline-none focus:border-[#D9165E]"
              />
              <p className="mt-1 text-[11px] text-slate-500 dark:text-[#9CA3AF]">
                Заполняйте даты только после проверки источника. Без источника редакция не будет участвовать в отборе по дате события.
              </p>
            </div>

            <div className="lg:col-span-2">
              <label htmlFor="act-hierarchy" className="block text-xs font-medium text-slate-700 dark:text-[#D4D4D8] mb-1.5">
                Юридическая сила (иерархия НПА)
              </label>
              <select
                id="act-hierarchy"
                value={hierarchyLevel}
                onChange={(e) => setHierarchyLevel(Number(e.target.value) as HierarchyLevel)}
                className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-[#2E2E38] rounded-md bg-white dark:bg-[#131317] text-slate-900 dark:text-[#F3F4F6] focus:outline-none focus:border-[#D9165E]"
              >
                {HIERARCHY_LEVELS.map((lvl) => (
                  <option key={lvl} value={lvl}>
                    {HIERARCHY_LABELS[lvl]}
                  </option>
                ))}
              </select>
            </div>

            <div className="lg:col-span-2">
              <label htmlFor="act-status" className="block text-xs font-medium text-slate-700 dark:text-[#D4D4D8] mb-1.5">
                Статус редакции
              </label>
              <select
                id="act-status"
                value={editionStatus}
                onChange={(e) => setEditionStatus(e.target.value as EditionStatus)}
                className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-[#2E2E38] rounded-md bg-white dark:bg-[#131317] text-slate-900 dark:text-[#F3F4F6] focus:outline-none focus:border-[#D9165E]"
              >
                <option value="active">{EDITION_STATUS_LABELS.active}</option>
                <option value="unverified">{EDITION_STATUS_LABELS.unverified}</option>
                <option value="archived">{EDITION_STATUS_LABELS.archived}</option>
              </select>
            </div>
          </div>

          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
              <label htmlFor="act-text" className="text-xs font-medium text-slate-700 dark:text-[#D4D4D8]">
                Полный текст акта (с нумерацией статей) *
              </label>
              <label className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium text-slate-700 dark:text-[#D4D4D8] bg-slate-100 dark:bg-[#23232A] border border-slate-200 dark:border-[#343440] rounded-md hover:bg-slate-200/70 dark:hover:bg-[#2D2D36] cursor-pointer">
                <FileUp className="w-3.5 h-3.5" aria-hidden="true" />
                Загрузить из .txt / .md
                <input
                  type="file"
                  accept=".txt,.md,text/plain"
                  onChange={handleFileUpload}
                  className="sr-only"
                />
              </label>
            </div>
            <textarea
              id="act-text"
              rows={10}
              value={fullText}
              onChange={(e) => setFullText(e.target.value)}
              placeholder="Вставьте полный текст кодекса или закона (Статья 1. Основные положения...)..."
              className="w-full px-3 py-2.5 text-sm font-mono-tabular leading-relaxed bg-white dark:bg-[#131317] border border-slate-300 dark:border-[#2E2E38] rounded-md text-slate-900 dark:text-[#F3F4F6] placeholder:text-slate-400 dark:placeholder:text-[#71717A] focus:outline-none focus:border-[#D9165E] resize-y"
            />
            <p className="text-xs text-slate-500 dark:text-[#9CA3AF] mt-1 font-mono-tabular">
              Символов: {fullText.length.toLocaleString('ru-RU')}
            </p>
          </div>

          {formError && (
            <p role="alert" className="text-xs font-medium text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800/60 rounded-md px-3 py-2">
              {formError}
            </p>
          )}

          <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-100 dark:border-[#272730]">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="px-4 py-2 text-sm font-medium text-slate-700 dark:text-[#D4D4D8] bg-white dark:bg-[#23232A] border border-slate-300 dark:border-[#343440] rounded-md hover:bg-slate-50 dark:hover:bg-[#2D2D36]"
            >
              Отмена
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-sm font-medium text-white bg-[#D9165E] hover:bg-[#C01252] dark:bg-[#E11D67] dark:hover:bg-[#F02672] rounded-md disabled:opacity-50"
            >
              {submitting ? 'Сохранение...' : editingId ? 'Обновить акт' : 'Сохранить в базу'}
            </button>
          </div>
        </form>
      )}

      {/* Search & Filter Controls */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
        <div className="flex-1">
          <label htmlFor="laws-search" className="sr-only">
            Поиск по нормативным актам и статьям
          </label>
          <input
            id="laws-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Поиск по названию, шифру или тексту статей..."
            className="w-full px-3.5 py-2 text-sm bg-white dark:bg-[#1B1B20] border border-slate-300 dark:border-[#2E2E38] rounded-md text-slate-900 dark:text-[#F3F4F6] placeholder:text-slate-400 dark:placeholder:text-[#71717A] focus:outline-none focus:border-[#D9165E]"
          />
        </div>
        <div>
          <label htmlFor="laws-hierarchy-filter" className="sr-only">
            Фильтр по юридической силе
          </label>
          <select
            id="laws-hierarchy-filter"
            value={hierarchyFilter}
            onChange={(e) => setHierarchyFilter(e.target.value)}
            className="w-full sm:w-auto px-3 py-2 text-sm bg-white dark:bg-[#1B1B20] border border-slate-300 dark:border-[#2E2E38] rounded-md text-slate-900 dark:text-[#F3F4F6] focus:outline-none focus:border-[#D9165E]"
          >
            <option value="all">Вся иерархия НПА</option>
            {HIERARCHY_LEVELS.map((lvl) => (
              <option key={lvl} value={String(lvl)}>
                {HIERARCHY_LABELS[lvl]}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Acts Table / List */}
      {filteredActs.length === 0 ? (
        <div className="bg-white dark:bg-[#1B1B20] border border-slate-200 dark:border-[#2A2A33] rounded-lg p-10 text-center">
          <p className="text-sm font-medium text-slate-800 dark:text-[#D4D4D8]">
            {acts.length === 0
              ? 'Нормативно-правовая база пока пуста.'
              : 'По вашему запросу акты не найдены.'}
          </p>
          {canEdit && acts.length === 0 && (
            <button
              type="button"
              onClick={openNewForm}
              className="mt-4 px-4 py-2 text-sm font-medium text-white bg-[#D9165E] hover:bg-[#C01252] dark:bg-[#E11D67] dark:hover:bg-[#F02672] rounded-md"
            >
              Загрузить первый акт
            </button>
          )}
        </div>
      ) : (
        <div className="bg-white dark:bg-[#1B1B20] border border-slate-200 dark:border-[#2A2A33] rounded-lg divide-y divide-slate-200 dark:divide-[#2A2A33]">
          {filteredActs.map((act) => (
            <div
              key={act.id}
              className="p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 dark:hover:bg-[#222229] transition-colors"
            >
              <div className="min-w-0">
                <div className="text-base font-semibold text-slate-900 dark:text-white truncate">
                  {act.title}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-600 dark:text-[#9CA3AF]">
                  <span className="font-mono-tabular font-medium text-slate-800 dark:text-[#E4E4E7]">
                    {act.shortCode}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{HIERARCHY_LABELS[act.hierarchyLevel]}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">Ред. {act.editionDate}</span>
                  {act.effectiveFrom && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular">
                        Действует {act.effectiveFrom} — {act.effectiveTo || 'без даты окончания'}
                      </span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span
                    className={
                      act.editionStatus === 'active'
                        ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                        : act.editionStatus === 'archived'
                        ? 'text-slate-500 dark:text-[#71717A]'
                        : 'text-amber-700 dark:text-amber-300 font-medium'
                    }
                  >
                    {EDITION_STATUS_LABELS[act.editionStatus]}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">
                    {act.articleCount} ст.
                  </span>
                  {(() => {
                    const diag = diagnosticsByAct.get(act.id);
                    if (!diag) return null;
                    const tone =
                      diag.level === 'ok'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : diag.level === 'warn'
                        ? 'text-amber-700 dark:text-amber-300'
                        : 'text-red-700 dark:text-red-400';
                    return (
                      <>
                        <span aria-hidden="true">·</span>
                        <button
                          type="button"
                          onClick={() => setInspectedAct(act)}
                          title={diag.warnings.join('\n') || diag.summary}
                          className={`inline-flex items-center gap-1 font-medium hover:underline ${tone}`}
                        >
                          {diag.level === 'ok' ? (
                            <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                          ) : (
                            <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                          )}
                          {diag.summary}
                        </button>
                      </>
                    );
                  })()}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setInspectedAct(act)}
                  aria-label={`Просмотреть статьи «${act.title}»`}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-[#D4D4D8] bg-white dark:bg-[#23232A] border border-slate-300 dark:border-[#343440] rounded-md hover:bg-slate-50 dark:hover:bg-[#2D2D36] whitespace-nowrap shrink-0"
                >
                  <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                  Статьи
                </button>
                {canEdit && (
                  <>
                    <button
                      type="button"
                      onClick={() => openEditForm(act)}
                      aria-label={`Редактировать «${act.title}»`}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-[#D4D4D8] bg-white dark:bg-[#23232A] border border-slate-300 dark:border-[#343440] rounded-md hover:bg-slate-50 dark:hover:bg-[#2D2D36] whitespace-nowrap shrink-0"
                    >
                      <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                      Изменить
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteAct(act.id)}
                      aria-label={`Удалить «${act.title}»`}
                      className="p-1.5 text-slate-500 dark:text-[#9CA3AF] hover:text-red-700 dark:hover:text-red-400 border border-slate-200 dark:border-[#343440] rounded-md hover:border-red-200 dark:hover:border-red-800/60 transition-colors"
                    >
                      <Trash2 className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Article Inspector Modal */}
      {inspectedAct && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="inspect-act-title"
          className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-black/75 flex items-center justify-center p-4"
        >
          <div className="bg-white dark:bg-[#1B1B20] border border-slate-200 dark:border-[#2A2A33] rounded-lg max-w-3xl w-full max-h-[85vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#2A2A33] flex items-start justify-between gap-4">
              <div>
                <h2 id="inspect-act-title" className="font-display text-xl font-bold text-slate-900 dark:text-white">
                  {inspectedAct.title}
                </h2>
                <p className="text-xs text-slate-600 dark:text-[#9CA3AF] mt-1">
                  {inspectedAct.shortCode} · Редакция: {inspectedAct.editionDate}
                  {inspectedAct.effectiveFrom
                    ? ` · Действует: ${inspectedAct.effectiveFrom} — ${inspectedAct.effectiveTo || 'без даты окончания'}`
                    : ' · Интервал действия не указан'}
                  · {EDITION_STATUS_LABELS[inspectedAct.editionStatus]} · Сегментов: {inspectedAct.articles.length}
                  {inspectedAct.effectiveSource ? ` · Источник дат: ${inspectedAct.effectiveSource}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectedAct(null)}
                aria-label="Закрыть просмотр акта"
                className="p-1.5 text-slate-500 dark:text-[#A1A1AA] hover:text-slate-900 dark:hover:text-white rounded-md"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            {(() => {
              const diag = diagnosticsByAct.get(inspectedAct.id);
              if (!diag) return null;
              const box =
                diag.level === 'ok'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-200'
                  : diag.level === 'warn'
                  ? 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200'
                  : 'border-red-200 bg-red-50 text-red-900 dark:border-red-800/60 dark:bg-red-950/40 dark:text-red-200';
              return (
                <div className={`mx-5 mt-4 rounded-md border px-3 py-2.5 text-xs leading-relaxed ${box}`}>
                  <div className="font-semibold">Проверка разбора: {diag.summary}</div>
                  <div className="mt-1 font-mono-tabular">
                    Статей: {diag.articleCount}
                    {diag.repealedCount > 0 ? ` · утратили силу: ${diag.repealedCount}` : ''}
                    {diag.withPartsCount > 0 ? ` · с разметкой частей/пунктов: ${diag.withPartsCount}` : ''}
                    {diag.longest ? ` · самая длинная: ${diag.longest.number} (${diag.longest.chars.toLocaleString('ru-RU')} симв.)` : ''}
                  </div>
                  {diag.warnings.length > 0 && (
                    <ul className="mt-1.5 list-disc pl-4 space-y-0.5">
                      {diag.warnings.map((w) => (
                        <li key={w}>{w}</li>
                      ))}
                    </ul>
                  )}
                  {diag.level !== 'ok' && canEdit && (
                    <p className="mt-1.5">
                      Исправьте оформление заголовков в тексте акта (кнопка «Изменить») и сохраните: акт будет разобран заново.
                    </p>
                  )}
                </div>
              );
            })()}
            <div className="p-5 overflow-y-auto divide-y divide-slate-100 dark:divide-[#272730]">
              {inspectedAct.articles.map((art) => (
                <div key={art.id} className="py-3 first:pt-0 last:pb-0">
                  <div className="text-xs font-mono-tabular font-semibold text-slate-800 dark:text-[#F43F85]">
                    {art.articleNumber} — {art.heading}
                    {art.repealed && (
                      <span className="ml-2 font-sans font-medium text-slate-500 dark:text-[#9CA3AF]">(утратила силу)</span>
                    )}
                  </div>
                  <pre className="mt-1.5 text-sm text-slate-700 dark:text-[#E4E4E7] whitespace-pre-wrap font-sans leading-relaxed">
                    {art.content}
                  </pre>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
