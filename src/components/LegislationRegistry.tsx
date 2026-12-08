import React, { useState } from 'react';
import { Eye, FileUp, Pencil, Plus, Trash2, X } from 'lucide-react';
import {
  EDITION_STATUS_LABELS,
  HIERARCHY_LABELS,
  type EditionStatus,
  type HierarchyLevel,
  type LawAct,
} from '../types/legal';

interface LegislationRegistryProps {
  acts: LawAct[];
  canEdit: boolean;
  onSaveAct: (input: {
    id?: string;
    title: string;
    shortCode: string;
    hierarchyLevel: HierarchyLevel;
    editionDate: string;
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

  // Form fields
  const [title, setTitle] = useState('');
  const [shortCode, setShortCode] = useState('');
  const [hierarchyLevel, setHierarchyLevel] = useState<HierarchyLevel>(2);
  const [editionDate, setEditionDate] = useState('');
  const [editionStatus, setEditionStatus] = useState<EditionStatus>('active');
  const [fullText, setFullText] = useState('');
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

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
    setHierarchyLevel(2);
    setEditionDate(new Date().toISOString().slice(0, 10));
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

    setSubmitting(true);
    try {
      await onSaveAct({
        id: editingId,
        title: title.trim(),
        shortCode: shortCode.trim(),
        hierarchyLevel,
        editionDate: editionDate.trim() || 'Не указана',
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
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-slate-900">
            База законодательства (Orlando)
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Загружайте кодексы, законы и постановления с указанием иерархии и редакции. Текст автоматически разбивается по статьям.
          </p>
        </div>

        {canEdit && (
          <button
            type="button"
            onClick={openNewForm}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto"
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
          className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
        >
          <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-100">
            <h2 className="text-base font-semibold text-slate-900">
              {editingId ? 'Редактирование нормативного акта' : 'Загрузка нового нормативного акта'}
            </h2>
            <button
              type="button"
              onClick={() => setShowForm(false)}
              aria-label="Закрыть форму акта"
              className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="lg:col-span-2">
              <label htmlFor="act-title" className="block text-xs font-medium text-slate-700 mb-1.5">
                Полное название акта *
              </label>
              <input
                id="act-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Например: Уголовный кодекс штата San Andreas"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-slate-900"
              />
            </div>

            <div>
              <label htmlFor="act-code" className="block text-xs font-medium text-slate-700 mb-1.5">
                Краткий шифр *
              </label>
              <input
                id="act-code"
                type="text"
                value={shortCode}
                onChange={(e) => setShortCode(e.target.value)}
                placeholder="УК SA"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-slate-900"
              />
            </div>

            <div>
              <label htmlFor="act-date" className="block text-xs font-medium text-slate-700 mb-1.5">
                Дата принятия / редакции
              </label>
              <input
                id="act-date"
                type="text"
                value={editionDate}
                onChange={(e) => setEditionDate(e.target.value)}
                placeholder="2026-12-01 или Не указана"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-slate-900"
              />
            </div>

            <div className="lg:col-span-2">
              <label htmlFor="act-hierarchy" className="block text-xs font-medium text-slate-700 mb-1.5">
                Юридическая сила (иерархия НПА)
              </label>
              <select
                id="act-hierarchy"
                value={hierarchyLevel}
                onChange={(e) => setHierarchyLevel(Number(e.target.value) as HierarchyLevel)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:border-slate-900"
              >
                {([1, 2, 3, 4, 5] as HierarchyLevel[]).map((lvl) => (
                  <option key={lvl} value={lvl}>
                    {HIERARCHY_LABELS[lvl]}
                  </option>
                ))}
              </select>
            </div>

            <div className="lg:col-span-2">
              <label htmlFor="act-status" className="block text-xs font-medium text-slate-700 mb-1.5">
                Статус редакции
              </label>
              <select
                id="act-status"
                value={editionStatus}
                onChange={(e) => setEditionStatus(e.target.value as EditionStatus)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:border-slate-900"
              >
                <option value="active">{EDITION_STATUS_LABELS.active}</option>
                <option value="unverified">{EDITION_STATUS_LABELS.unverified}</option>
                <option value="archived">{EDITION_STATUS_LABELS.archived}</option>
              </select>
            </div>
          </div>

          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
              <label htmlFor="act-text" className="text-xs font-medium text-slate-700">
                Полный текст акта (с сохранением нумерации статей) *
              </label>
              <label className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium text-slate-700 bg-slate-100 border border-slate-200 rounded-md hover:bg-slate-200/70 cursor-pointer">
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
              placeholder="Вставьте полный текст кодекса или закона (например: Статья 1. Основные положения...)..."
              className="w-full px-3 py-2.5 text-sm font-mono-tabular leading-relaxed border border-slate-300 rounded-md focus:outline-none focus:border-slate-900 resize-y"
            />
            <p className="text-xs text-slate-500 mt-1 font-mono-tabular">
              Символов: {fullText.length.toLocaleString('ru-RU')}
            </p>
          </div>

          {formError && (
            <p role="alert" className="text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-2">
              {formError}
            </p>
          )}

          <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
            >
              Отмена
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50"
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
            className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:border-slate-900"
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
            className="w-full sm:w-auto px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:border-slate-900"
          >
            <option value="all">Вся иерархия НПА</option>
            {([1, 2, 3, 4, 5] as HierarchyLevel[]).map((lvl) => (
              <option key={lvl} value={String(lvl)}>
                {HIERARCHY_LABELS[lvl]}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Acts Table / List */}
      {filteredActs.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-lg p-10 text-center">
          <p className="text-sm font-medium text-slate-800">
            {acts.length === 0
              ? 'Нормативно-правовая база пока пуста.'
              : 'По вашему запросу акты не найдены.'}
          </p>
          {canEdit && acts.length === 0 && (
            <button
              type="button"
              onClick={openNewForm}
              className="mt-4 px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800"
            >
              Загрузить первый акт
            </button>
          )}
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-200">
          {filteredActs.map((act) => (
            <div
              key={act.id}
              className="p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 transition-colors"
            >
              <div className="min-w-0">
                <div className="text-base font-semibold text-slate-900 truncate">
                  {act.title}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-600">
                  <span className="font-mono-tabular font-medium text-slate-800">
                    {act.shortCode}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{HIERARCHY_LABELS[act.hierarchyLevel]}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">Ред. {act.editionDate}</span>
                  <span aria-hidden="true">·</span>
                  <span
                    className={
                      act.editionStatus === 'active'
                        ? 'text-emerald-700 font-medium'
                        : act.editionStatus === 'archived'
                        ? 'text-slate-500'
                        : 'text-amber-700 font-medium'
                    }
                  >
                    {EDITION_STATUS_LABELS[act.editionStatus]}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">
                    {act.articleCount} ст. / {act.charCount.toLocaleString('ru-RU')} симв.
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setInspectedAct(act)}
                  aria-label={`Просмотреть статьи «${act.title}»`}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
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
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
                    >
                      <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                      Изменить
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteAct(act.id)}
                      aria-label={`Удалить «${act.title}»`}
                      className="p-1.5 text-slate-500 hover:text-red-700 border border-slate-200 rounded-md hover:border-red-200 transition-colors"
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
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
        >
          <div className="bg-white border border-slate-200 rounded-lg max-w-3xl w-full max-h-[85vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-4">
              <div>
                <h2 id="inspect-act-title" className="font-display text-xl font-bold text-slate-900">
                  {inspectedAct.title}
                </h2>
                <p className="text-xs text-slate-600 mt-1">
                  {inspectedAct.shortCode} · Редакция: {inspectedAct.editionDate} · {EDITION_STATUS_LABELS[inspectedAct.editionStatus]} · Распознано сегментов: {inspectedAct.articles.length}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectedAct(null)}
                aria-label="Закрыть просмотр акта"
                className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto divide-y divide-slate-100">
              {inspectedAct.articles.map((art) => (
                <div key={art.id} className="py-3 first:pt-0 last:pb-0">
                  <div className="text-xs font-mono-tabular font-semibold text-slate-800">
                    {art.articleNumber} — {art.heading}
                  </div>
                  <pre className="mt-1.5 text-sm text-slate-700 whitespace-pre-wrap font-sans leading-relaxed">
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
