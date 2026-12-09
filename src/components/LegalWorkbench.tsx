import React, { useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileText,
  RefreshCw,
  Save,
  AlertTriangle,
} from 'lucide-react';
import {
  DOCUMENT_TYPES,
  type AnalysisMode,
  type CharterConfig,
  type LawAct,
  type LegalCaseRecord,
  type LlmResponseMeta,
  type MatchedArticleRef,
} from '../types/legal';
import type { StyleAuditResult } from '../utils/antiAiStyle';
import { auth } from '../firebase';
import { LegalOutputRenderer } from './LegalOutputRenderer';

interface LegalWorkbenchProps {
  chamberId: string;
  acts: LawAct[];
  actsReady: boolean;
  charter: CharterConfig;
  selectedCase: LegalCaseRecord | null;
  canEditLaws: boolean;
  canEditArchive: boolean;
  onSaveCase: (payload: {
    id?: string;
    title: string;
    mode: AnalysisMode;
    documentType: string;
    inputFacts: string;
    outputMarkdown: string;
    citedActs: string[];
    matchedRefs?: MatchedArticleRef[];
  }) => Promise<LegalCaseRecord>;
  onNavigateToLaws: () => void;
}

interface AnalyzeResponse {
  text: string;
  styleAudit: StyleAuditResult;
  meta?: LlmResponseMeta;
  contextMeta: {
    usedFullCorpus: boolean;
    includedActTitles: string[];
    matchedRefs: MatchedArticleRef[];
    warnings: string[];
    totalCorpusChars: number;
  };
}

const MODE_OPTIONS: Array<{ id: AnalysisMode; label: string }> = [
  { id: 'analysis', label: 'Правовой анализ' },
  { id: 'document', label: 'Проект акта' },
  { id: 'consultation', label: 'Консультация' },
];

export const LegalWorkbench: React.FC<LegalWorkbenchProps> = ({
  chamberId,
  acts,
  actsReady,
  charter,
  selectedCase,
  canEditLaws,
  canEditArchive,
  onSaveCase,
  onNavigateToLaws,
}) => {
  const [mode, setMode] = useState<AnalysisMode>(selectedCase?.mode || 'analysis');
  const [documentType, setDocumentType] = useState<string>(
    selectedCase?.documentType || DOCUMENT_TYPES[0],
  );
  const [title, setTitle] = useState<string>(selectedCase?.title || '');
  const [query, setQuery] = useState<string>(selectedCase?.inputFacts || '');
  const [extraNotes, setExtraNotes] = useState<string>('');
  const [includeArchived, setIncludeArchived] = useState<boolean>(false);

  const [output, setOutput] = useState<string>(selectedCase?.outputMarkdown || '');
  const [styleAudit, setStyleAudit] = useState<StyleAuditResult | null>(null);
  const [contextMeta, setContextMeta] = useState<AnalyzeResponse['contextMeta'] | null>(null);
  const [llmMeta, setLlmMeta] = useState<LlmResponseMeta | null>(null);
  const [activeCaseId, setActiveCaseId] = useState<string | undefined>(selectedCase?.id);

  const [loading, setLoading] = useState<boolean>(false);
  const [humanizing, setHumanizing] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);
  const [savedNotice, setSavedNotice] = useState<boolean>(false);
  const [formError, setFormError] = useState<string>('');
  const [apiError, setApiError] = useState<string>('');

  React.useEffect(() => {
    if (selectedCase) {
      setMode(selectedCase.mode);
      setDocumentType(selectedCase.documentType || DOCUMENT_TYPES[0]);
      setTitle(selectedCase.title);
      setQuery(selectedCase.inputFacts);
      setOutput(selectedCase.outputMarkdown);
      setActiveCaseId(selectedCase.id);
      setLlmMeta(null);
      setFormError('');
      setApiError('');
    }
  }, [selectedCase]);

  const activeActsCount = acts.filter((a) => a.editionStatus !== 'archived').length;
  const totalArticles = acts.reduce((sum, a) => sum + a.articleCount, 0);
  const hasCustomCharter = charter.mode !== 'default' && charter.content.trim().length > 0;

  const handleFillSample = () => {
    setFormError('');
    setMode('analysis');
    setTitle('Жалоба на задержание без предъявления удостоверения');
    setQuery(
      'Истец указывает, что 07.12.2026 возле здания мэрии Los Santos был задержан сотрудником LSPD. По утверждению истца, сотрудник не представился, не показал жетон или удостоверение и не разъяснил правило Миранды до проведения первичного обыска. Ответчик заявляет, что гражданин находился в маске и пытался скрыться, но видеозапись с бодикамеры к материалам не приложена.',
    );
    setExtraNotes('Требуется оценить допустимость доказательств и указать, каких норм и материалов не хватает.');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    setApiError('');
    setSavedNotice(false);

    if (query.trim().length < 5) {
      setFormError('Заполните фабулу ситуации, правовой вопрос или текст для анализа (минимум 5 символов).');
      return;
    }

    setLoading(true);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      const response = await fetch('/api/analyze', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        body: JSON.stringify({
          chamberId,
          mode,
          documentType: mode === 'document' ? documentType : '',
          query,
          extraNotes,
          includeArchived,
          charter: hasCustomCharter ? charter : null,
          acts: acts.map((a) => ({
            id: a.id,
            chamberId: a.chamberId,
            title: a.title,
            shortCode: a.shortCode,
            hierarchyLevel: a.hierarchyLevel,
            editionDate: a.editionDate,
            editionStatus: a.editionStatus,
            fullText: a.fullText,
          })),
        }),
      });

      const data = await response.json();
      if (!response.ok) {
        setApiError(data.error || 'Не удалось получить заключение от сервера.');
        return;
      }

      const result = data as AnalyzeResponse;
      setOutput(result.text);
      setStyleAudit(result.styleAudit);
      setContextMeta(result.contextMeta);
      setLlmMeta(result.meta || null);
      setActiveCaseId(undefined);
    } catch (err) {
      setApiError(
        err instanceof Error
          ? `Ошибка соединения с сервером: ${err.message}`
          : 'Ошибка соединения с сервером.',
      );
    } finally {
      setLoading(false);
    }
  };

  const handleHumanize = async () => {
    if (!output.trim() || humanizing) return;
    setHumanizing(true);
    setApiError('');
    try {
      const idToken = await auth.currentUser?.getIdToken();
      const response = await fetch('/api/humanize', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        body: JSON.stringify({ text: output, chamberId }),
      });
      const data = await response.json();
      if (!response.ok) {
        setApiError(data.error || 'Не удалось доработать стиль текста.');
        return;
      }
      setOutput(data.text);
      setStyleAudit(data.styleAudit);
      if (data.meta) {
        setLlmMeta(data.meta as LlmResponseMeta);
      }
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Ошибка сети при редактуре стиля.');
    } finally {
      setHumanizing(false);
    }
  };

  const handleCopy = async () => {
    if (!output) return;
    try {
      await navigator.clipboard.writeText(output);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback ignored
    }
  };

  const handleDownloadTxt = () => {
    if (!output) return;
    const blob = new Blob([output], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${(title.trim() || 'zaklyuchenie-orlando').replace(/[^\wа-яА-ЯёЁ-]+/g, '_')}.txt`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleSave = async () => {
    if (!output.trim() || saving) return;
    setSaving(true);
    setApiError('');
    try {
      const derivedTitle =
        title.trim() ||
        query.trim().split('\n')[0].slice(0, 72) ||
        'Правовое заключение без названия';
      const saved = await onSaveCase({
        id: activeCaseId,
        title: derivedTitle,
        mode,
        documentType: mode === 'document' ? documentType : '',
        inputFacts: query.trim(),
        outputMarkdown: output.trim(),
        citedActs: contextMeta?.includedActTitles || [],
        matchedRefs: contextMeta?.matchedRefs,
      });
      setActiveCaseId(saved.id);
      setTitle(saved.title);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2500);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Ошибка сохранения в архив.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section aria-label="Рабочее место аналитика" className="space-y-6">
      {/* Workspace Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-[#2A2A33]">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white text-balance">
            Судебная аналитика и подготовка актов
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs sm:text-sm text-slate-600 dark:text-[#A1A1AA]">
            <span>Сервер Orlando</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-tabular">
              НПА: {activeActsCount}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-tabular">Статей: {totalArticles}</span>
            {hasCustomCharter && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#D9165E] dark:text-[#F43F85] font-medium">
                  ТЗ: {charter.title}
                </span>
              </>
            )}
          </div>
        </div>

        <div
          role="tablist"
          aria-label="Режим работы аналитика"
          className="inline-flex max-w-full overflow-x-auto items-center p-1 bg-slate-100 dark:bg-[#141418] border border-slate-200 dark:border-[#2A2A33] rounded-lg self-start lg:self-auto"
        >
          {MODE_OPTIONS.map((opt) => {
            const active = mode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setMode(opt.id)}
                className={`px-3 py-1.5 text-xs sm:text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-white dark:bg-[#272730] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-[#A1A1AA] hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {actsReady && acts.length === 0 && (
        <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-sm text-amber-900 dark:text-amber-200">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
            <span>
              В базе пока нет нормативных актов Orlando. Загрузите кодексы и законы для точных ссылок.
            </span>
          </div>
          {canEditLaws && (
            <button
              type="button"
              onClick={onNavigateToLaws}
              className="px-3.5 py-1.5 text-xs font-medium bg-amber-900 dark:bg-amber-700 text-white rounded-md hover:bg-amber-800 dark:hover:bg-amber-600 transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto"
            >
              Загрузить законы
            </button>
          )}
        </div>
      )}

      {/* Main 2-column Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left: Input Form */}
        <form
          onSubmit={handleSubmit}
          noValidate
          className="lg:col-span-5 bg-white dark:bg-[#1B1B20] border border-slate-200 dark:border-[#2A2A33] rounded-lg p-5 flex flex-col justify-between gap-4"
        >
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Материалы дела и запрос
              </h2>
              <button
                type="button"
                onClick={handleFillSample}
                className="text-xs font-medium text-slate-600 dark:text-[#A1A1AA] hover:text-[#D9165E] dark:hover:text-[#F43F85] underline underline-offset-2 whitespace-nowrap shrink-0"
              >
                Пример фабулы
              </button>
            </div>

            <div>
              <label htmlFor="case-title" className="block text-xs font-medium text-slate-700 dark:text-[#D4D4D8] mb-1.5">
                Название дела (для архива)
              </label>
              <input
                id="case-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Иск №412 — оспаривание увольнения"
                className="w-full px-3 py-2 text-sm bg-white dark:bg-[#131317] border border-slate-300 dark:border-[#2E2E38] rounded-md text-slate-900 dark:text-[#F3F4F6] placeholder:text-slate-400 dark:placeholder:text-[#71717A] focus:outline-none focus:ring-2 focus:ring-[#D9165E]/20 focus:border-[#D9165E]"
              />
            </div>

            {mode === 'document' && (
              <div>
                <label htmlFor="doc-type" className="block text-xs font-medium text-slate-700 dark:text-[#D4D4D8] mb-1.5">
                  Вид судебного акта
                </label>
                <select
                  id="doc-type"
                  value={documentType}
                  onChange={(e) => setDocumentType(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-[#131317] border border-slate-300 dark:border-[#2E2E38] rounded-md text-slate-900 dark:text-[#F3F4F6] focus:outline-none focus:ring-2 focus:ring-[#D9165E]/20 focus:border-[#D9165E]"
                >
                  {DOCUMENT_TYPES.map((dt) => (
                    <option key={dt} value={dt}>
                      {dt}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label htmlFor="case-facts" className="block text-xs font-medium text-slate-700 dark:text-[#D4D4D8] mb-1.5">
                {mode === 'consultation'
                  ? 'Текст проекта документа или позиции *'
                  : 'Обстоятельства дела, доводы и доказательства *'}
              </label>
              <textarea
                id="case-facts"
                rows={10}
                required
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  if (formError) setFormError('');
                }}
                placeholder={
                  mode === 'consultation'
                    ? 'Вставьте черновик иска, постановления, ходатайства или правовую позицию...'
                    : 'Опишите установленные факты, заявления сторон, имеющиеся доказательства и вопрос...'
                }
                className="w-full px-3 py-2.5 text-sm leading-relaxed bg-white dark:bg-[#131317] border border-slate-300 dark:border-[#2E2E38] rounded-md text-slate-900 dark:text-[#F3F4F6] placeholder:text-slate-400 dark:placeholder:text-[#71717A] focus:outline-none focus:ring-2 focus:ring-[#D9165E]/20 focus:border-[#D9165E] resize-y"
              />
            </div>

            <div>
              <label htmlFor="case-notes" className="block text-xs font-medium text-slate-700 dark:text-[#D4D4D8] mb-1.5">
                Уточнения или реквизиты (необязательно)
              </label>
              <textarea
                id="case-notes"
                rows={3}
                value={extraNotes}
                onChange={(e) => setExtraNotes(e.target.value)}
                placeholder="Дата, состав суда, номера статей..."
                className="w-full px-3 py-2 text-sm bg-white dark:bg-[#131317] border border-slate-300 dark:border-[#2E2E38] rounded-md text-slate-900 dark:text-[#F3F4F6] placeholder:text-slate-400 dark:placeholder:text-[#71717A] focus:outline-none focus:ring-2 focus:ring-[#D9165E]/20 focus:border-[#D9165E] resize-y"
              />
            </div>

            <div className="flex items-center gap-2">
              <input
                id="include-archived"
                type="checkbox"
                checked={includeArchived}
                onChange={(e) => setIncludeArchived(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 dark:border-[#3A3A46] accent-[#D9165E]"
              />
              <label htmlFor="include-archived" className="text-xs text-slate-700 dark:text-[#A1A1AA]">
                Учитывать архивные редакции актов
              </label>
            </div>

            {formError && (
              <p role="alert" className="text-xs font-medium text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800/60 rounded-md px-3 py-2">
                {formError}
              </p>
            )}
          </div>

          <div className="pt-3 border-t border-slate-100 dark:border-[#272730] flex items-center justify-end">
            <button
              type="submit"
              disabled={loading}
              className="w-full sm:w-auto px-5 py-2.5 text-sm font-medium text-white bg-[#D9165E] hover:bg-[#C01252] dark:bg-[#E11D67] dark:hover:bg-[#F02672] rounded-md disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
            >
              {loading
                ? 'Идёт правовой разбор...'
                : mode === 'document'
                ? 'Подготовить проект акта'
                : mode === 'consultation'
                ? 'Проверить документ'
                : 'Сформировать заключение'}
            </button>
          </div>
        </form>

        {/* Right: Output Document Sheet */}
        <div className="lg:col-span-7 bg-white dark:bg-[#1B1B20] border border-slate-200 dark:border-[#2A2A33] rounded-lg p-5 sm:p-6 flex flex-col justify-between min-h-[540px]">
          <div className="flex flex-col flex-1">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 mb-4 border-b border-slate-200 dark:border-[#2A2A33]">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  {mode === 'document'
                    ? 'Проект судебного документа'
                    : mode === 'consultation'
                    ? 'Заключение по результатам проверки'
                    : 'Правовое заключение'}
                </h2>
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 dark:text-[#9CA3AF] mt-0.5">
                  {contextMeta && (
                    <span>
                      {contextMeta.usedFullCorpus
                        ? `Актуальный корпус (${contextMeta.includedActTitles.length} НПА)`
                        : `Статьи из ${contextMeta.includedActTitles.length} НПА`}
                    </span>
                  )}
                  {llmMeta && (
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded font-medium ${
                        llmMeta.externalUsed
                          ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                          : llmMeta.fallbackUsed
                          ? 'bg-sky-500/15 text-sky-800 dark:text-sky-300'
                          : 'bg-slate-100 dark:bg-[#23232A] text-slate-700 dark:text-[#D4D4D8]'
                      }`}
                    >
                      {llmMeta.fallbackUsed
                        ? `Основная модель недоступна, ответила резервная: ${llmMeta.provider} (${llmMeta.model})`
                        : `Ответил: ${llmMeta.model}`}
                    </span>
                  )}
                </div>
              </div>

              {output && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleHumanize}
                    disabled={humanizing}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-[#D4D4D8] bg-slate-100 dark:bg-[#23232A] border border-slate-200 dark:border-[#343440] rounded-md hover:bg-slate-200/70 dark:hover:bg-[#2D2D36] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${humanizing ? 'animate-spin' : ''}`} aria-hidden="true" />
                    {humanizing ? 'Правка...' : 'Убрать штампы ИИ'}
                  </button>
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-[#D4D4D8] bg-white dark:bg-[#23232A] border border-slate-300 dark:border-[#343440] rounded-md hover:bg-slate-50 dark:hover:bg-[#2D2D36] transition-colors whitespace-nowrap shrink-0"
                  >
                    {copied ? <Check className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
                    {copied ? 'Скопировано' : 'Скопировать'}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadTxt}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-[#D4D4D8] bg-white dark:bg-[#23232A] border border-slate-300 dark:border-[#343440] rounded-md hover:bg-slate-50 dark:hover:bg-[#2D2D36] transition-colors whitespace-nowrap shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    .txt
                  </button>
                  {canEditArchive && (
                    <button
                      type="button"
                      onClick={handleSave}
                      disabled={saving}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#D9165E] hover:bg-[#C01252] dark:bg-[#E11D67] dark:hover:bg-[#F02672] rounded-md disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                    >
                      <Save className="w-3.5 h-3.5" aria-hidden="true" />
                      {savedNotice ? 'Сохранено' : saving ? 'Сохранение...' : 'В архив'}
                    </button>
                  )}
                </div>
              )}
            </div>

            {apiError && (
              <div role="alert" className="mb-4 p-3.5 bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800/60 rounded-md text-sm text-red-800 dark:text-red-300">
                {apiError}
              </div>
            )}

            {llmMeta?.externalUsed && (
              <div
                role="status"
                className="mb-4 p-3.5 bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-700/60 rounded-md flex items-start gap-2.5 text-xs sm:text-sm font-medium text-amber-900 dark:text-amber-200"
              >
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
                <span>
                  Ответ получен от внешней нейросети ({llmMeta.provider} · {llmMeta.model}), проверьте ссылки на нормы.
                </span>
              </div>
            )}

            {llmMeta?.warning && (
              <div
                role="alert"
                className="mb-4 p-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/50 rounded-md text-xs text-amber-900 dark:text-amber-200"
              >
                Предупреждение для владельца: {llmMeta.warning}
              </div>
            )}

            {contextMeta?.warnings && contextMeta.warnings.length > 0 && (
              <div className="mb-4 p-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/50 rounded-md text-xs text-amber-900 dark:text-amber-200 space-y-1">
                {contextMeta.warnings.map((w, idx) => (
                  <p key={idx}>{w}</p>
                ))}
              </div>
            )}

            {loading ? (
              <div className="space-y-3 py-4" aria-busy="true" aria-label="Формирование заключения">
                <div className="h-5 w-1/3 bg-slate-100 dark:bg-[#272730] rounded" />
                <div className="h-4 w-full bg-slate-100 dark:bg-[#272730] rounded" />
                <div className="h-4 w-11/12 bg-slate-100 dark:bg-[#272730] rounded" />
                <div className="h-4 w-4/5 bg-slate-100 dark:bg-[#272730] rounded" />
                <div className="h-5 w-2/5 bg-slate-100 dark:bg-[#272730] rounded mt-6" />
                <div className="h-4 w-full bg-slate-100 dark:bg-[#272730] rounded" />
                <div className="h-4 w-10/12 bg-slate-100 dark:bg-[#272730] rounded" />
              </div>
            ) : output ? (
              <div className="flex-1 overflow-y-auto pr-1">
                <LegalOutputRenderer content={output} />
              </div>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center text-center py-12 px-4">
                <FileText className="w-8 h-8 text-slate-300 dark:text-[#3A3A46] mb-3" aria-hidden="true" />
                <p className="text-sm text-slate-600 dark:text-[#A1A1AA] max-w-md">
                  Заполните фабулу дела или вставьте проект документа слева, чтобы получить разбор по базе НПА Orlando.
                </p>
              </div>
            )}
          </div>

          {/* Style Audit & Matched Context Footer */}
          {(styleAudit || (contextMeta && contextMeta.matchedRefs.length > 0)) && (
            <div className="mt-5 pt-3.5 border-t border-slate-200 dark:border-[#2A2A33] space-y-1.5 text-xs text-slate-600 dark:text-[#9CA3AF]">
              {styleAudit && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className={styleAudit.clean ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-amber-700 dark:text-amber-300 font-medium'}>
                    {styleAudit.clean
                      ? 'Стиль: клише не обнаружены'
                      : `Найдены маркеры ИИ (${styleAudit.foundCliches.join(', ') || 'избыток тире'})`}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">Слов: {styleAudit.wordCount}</span>
                </div>
              )}

              {contextMeta && contextMeta.matchedRefs.length > 0 && (
                <div>
                  <span className="font-medium text-slate-700 dark:text-[#D4D4D8]">Нормы: </span>
                  {contextMeta.matchedRefs
                    .slice(0, 6)
                    .map((r) => `${r.shortCode} ${r.articleNumber}`)
                    .join(' · ')}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
