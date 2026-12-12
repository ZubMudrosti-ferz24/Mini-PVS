import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileText,
  RefreshCw,
  Save,
  Send,
  ShieldCheck,
  Square,
  Upload,
  XCircle,
} from 'lucide-react';
import {
  DOCUMENT_TYPES,
  type AiVerificationResult,
  type AnalysisMode,
  type CharterConfig,
  type FollowupTurn,
  type LawAct,
  type LegalCaseRecord,
  type LlmResponseMeta,
  type LlmUsageMeta,
  type MatchedArticleRef,
  type UsageSummaryResponse,
  type VerifiedCitationRef,
} from '../types/legal';
import { auditAiCliches, type StyleAuditResult } from '../utils/antiAiStyle';
import {
  DEBATE_ROUNDS_MARKER,
  splitDebateOutput,
  stripDebateMarkers,
} from '../utils/debateFormat';
import {
  exportAnalysisToDocx,
  exportAnalysisToPdf,
} from '../utils/documentExport';
import {
  computeInspectionHealthStatus,
  type InspectionHealthTone,
} from '../utils/inspectionStatus';
import { auth } from '../firebase';
import { authenticatedApiFetch } from '../services/sessionClient';
import { LegalOutputRenderer } from './LegalOutputRenderer';

interface LegalWorkbenchProps {
  chamberId: string;
  acts: LawAct[];
  actsReady: boolean;
  charter: CharterConfig;
  selectedCase: LegalCaseRecord | null;
  canEditLaws: boolean;
  canEditArchive: boolean;
  isOwner: boolean;
  usageSummary: UsageSummaryResponse | null;
  onRefreshUsage: () => Promise<void> | void;
  onSaveCase: (payload: {
    id?: string;
    title: string;
    mode: AnalysisMode;
    documentType: string;
    inputFacts: string;
    incidentDate?: string;
    outputMarkdown: string;
    citedActs: string[];
    matchedRefs?: MatchedArticleRef[];
  }) => Promise<LegalCaseRecord>;
  onClearSelectedCase?: () => void;
  onNavigateToLaws: () => void;
}

interface AnalyzeResponse {
  text: string;
  structuredUsed?: boolean;
  styleAudit: StyleAuditResult;
  verifiedCitations?: VerifiedCitationRef[];
  usage?: LlmUsageMeta;
  meta?: LlmResponseMeta;
  contextMeta: {
    usedFullCorpus: boolean;
    includedActTitles: string[];
    matchedRefs: MatchedArticleRef[];
    warnings: string[];
    totalCorpusChars: number;
    readingMode?: 'full' | 'selected';
    totalArticles?: number;
    includedArticleCount?: number;
    omitted?: Array<{ actTitle: string; shortCode: string; articleNumber: string; reason: 'budget' | 'partial' }>;
  };
}

const CITATION_STATUS_LABELS: Record<NonNullable<VerifiedCitationRef['status']>, string> = {
  verbatim: 'Подтверждена дословно',
  confirmed: 'Статья найдена (цитаты для проверки нет)',
  quote_mismatch: 'Цитата не совпадает с текстом статьи',
  not_in_prompt: 'Ссылка по памяти: текст статьи модели не передавался',
  part_missing: 'Указанных части или пункта в статье нет',
  repealed: 'Статья утратила силу',
  ambiguous: 'Неоднозначная ссылка: акт не указан',
  missing: 'Такой статьи нет в базе',
};

const MAX_QUERY_CHARS = 30_000;
const MAX_IMPORTED_DOCUMENT_CHARS = 100_000;
const MAX_EXTRA_NOTES_CHARS = 30_000;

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
  isOwner,
  usageSummary,
  onRefreshUsage,
  onSaveCase,
  onClearSelectedCase,
  onNavigateToLaws,
}) => {
  const [mode, setMode] = useState<AnalysisMode>(selectedCase?.mode || 'analysis');
  const [documentType, setDocumentType] = useState<string>(
    selectedCase?.documentType || DOCUMENT_TYPES[0],
  );
  const [title, setTitle] = useState<string>(selectedCase?.title || '');
  const [query, setQuery] = useState<string>(selectedCase?.inputFacts || '');
  const [incidentDate, setIncidentDate] = useState<string>(selectedCase?.incidentDate || '');
  const [isDocumentImport, setIsDocumentImport] = useState<boolean>(false);
  const activeQueryLimit = isDocumentImport ? MAX_IMPORTED_DOCUMENT_CHARS : MAX_QUERY_CHARS;
  const [extraNotes, setExtraNotes] = useState<string>('');
  const [includeArchived, setIncludeArchived] = useState<boolean>(false);
  const [strictMode, setStrictMode] = useState<boolean>(false);
  const [heavyMode, setHeavyMode] = useState<boolean>(false);
  const [debateMode, setDebateMode] = useState<boolean>(false);
  const [debateRoundsOpen, setDebateRoundsOpen] = useState<boolean>(false);
  const [inspectionPanelOpen, setInspectionPanelOpen] = useState<boolean>(false);
  const [externalDraft, setExternalDraft] = useState<string>('');

  const [output, setOutput] = useState<string>(selectedCase?.outputMarkdown || '');
  const [styleAudit, setStyleAudit] = useState<StyleAuditResult | null>(null);
  const [contextMeta, setContextMeta] = useState<AnalyzeResponse['contextMeta'] | null>(null);
  const [verifiedCitations, setVerifiedCitations] = useState<VerifiedCitationRef[]>([]);
  const [activeCitationId, setActiveCitationId] = useState<string | null>(null);
  const [aiVerification, setAiVerification] = useState<AiVerificationResult | null>(null);
  const [verifyingCitations, setVerifyingCitations] = useState<boolean>(false);
  const [llmMeta, setLlmMeta] = useState<LlmResponseMeta | null>(null);
  const [llmUsage, setLlmUsage] = useState<LlmUsageMeta | null>(null);
  const [activeCaseId, setActiveCaseId] = useState<string | undefined>(selectedCase?.id);

  // Follow-up conversation state stored in page state (without re-sending full corpus)
  const [followups, setFollowups] = useState<FollowupTurn[]>([]);
  const [followupInput, setFollowupInput] = useState<string>('');
  const [followupLoading, setFollowupLoading] = useState<boolean>(false);
  const [streamingFollowupQuestion, setStreamingFollowupQuestion] = useState<string>('');
  const [streamingFollowupAnswer, setStreamingFollowupAnswer] = useState<string>('');

  const [loading, setLoading] = useState<boolean>(false);
  const [streamingStatus, setStreamingStatus] = useState<string>('');
  const [humanizing, setHumanizing] = useState<boolean>(false);
  const [exportingFormat, setExportingFormat] = useState<'docx' | 'pdf' | null>(null);
  const [saving, setSaving] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);
  const [savedNotice, setSavedNotice] = useState<boolean>(false);

  // Auto-save to archive: result is stored automatically after generation, follow-ups and style edits.
  const [autoSave, setAutoSave] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('pvs_autosave_archive') !== '0';
    } catch {
      return true;
    }
  });
  const [autoSaveStatus, setAutoSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [autoSaveError, setAutoSaveError] = useState<string>('');
  const needsAutoSaveRef = useRef<boolean>(false);

  const handleToggleAutoSave = (next: boolean) => {
    setAutoSave(next);
    try {
      window.localStorage.setItem('pvs_autosave_archive', next ? '1' : '0');
    } catch {
      // Storage may be unavailable; the toggle still works for this session
    }
  };
  const [styleNotice, setStyleNotice] = useState<string>('');
  const [formError, setFormError] = useState<string>('');
  const [apiError, setApiError] = useState<string>('');
  const [pendingBudgetConfirm, setPendingBudgetConfirm] = useState<{
    label: string;
    percent: number;
    action: () => void;
  } | null>(null);

  const analyzeAbortRef = useRef<AbortController | null>(null);
  const followupAbortRef = useRef<AbortController | null>(null);
  const outputScrollRef = useRef<HTMLDivElement>(null);
  const importFileRef = useRef<HTMLInputElement>(null);
  const [activeTopicId, setActiveTopicId] = useState<string | null>(null);

  const { mainContent: mainOutputContent, roundsContent: debateRoundsContent } = useMemo(
    () => splitDebateOutput(output),
    [output],
  );

  const hasInspectionMetadata =
    verifiedCitations.length > 0 ||
    verifyingCitations ||
    Boolean(aiVerification) ||
    Boolean(styleAudit) ||
    Boolean(styleNotice) ||
    Boolean(llmUsage) ||
    Boolean(contextMeta && contextMeta.matchedRefs.length > 0);

  const hasInspectionSection = Boolean(output) || hasInspectionMetadata;

  const inspectionHealth = useMemo(
    () =>
      computeInspectionHealthStatus({
        hasOutput: Boolean(output),
        verifiedCitations,
        aiVerification,
        verifyingCitations,
        styleAudit,
        styleNotice,
        llmMeta,
        contextWarnings: contextMeta?.warnings,
        llmUsage,
        matchedRefsCount: contextMeta?.matchedRefs.length ?? 0,
      }),
    [
      output,
      verifiedCitations,
      aiVerification,
      verifyingCitations,
      styleAudit,
      styleNotice,
      llmMeta,
      contextMeta,
      llmUsage,
    ],
  );

  const inspectionDotToneClasses: Record<InspectionHealthTone, string> = {
    red: 'bg-red-600 dark:bg-red-500',
    yellow: 'bg-amber-500 dark:bg-amber-400',
    green: 'bg-emerald-600 dark:bg-emerald-500',
  };

  const tocItems = useMemo(() => {
    return mainOutputContent
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((line, lineIndex) => {
        const match = line.trim().match(/^(#{1,3})\s+(.+)$/);
        if (!match) return null;
        return {
          id: `main-output-heading-${lineIndex}`,
          level: match[1].length,
          title: match[2].replace(/\*\*/g, '').replace(/`/g, '').trim(),
        };
      })
      .filter((item): item is { id: string; level: number; title: string } => Boolean(item));
  }, [mainOutputContent]);

  const handleOutputScroll = () => {
    const container = outputScrollRef.current;
    if (!container) return;
    const threshold = container.getBoundingClientRect().top + 56;
    const headings = Array.from(
      container.querySelectorAll<HTMLElement>('[data-toc-id]'),
    );
    let currentId: string | null = headings[0]?.dataset.tocId || null;
    for (const heading of headings) {
      if (heading.getBoundingClientRect().top <= threshold) {
        currentId = heading.dataset.tocId || currentId;
      } else {
        break;
      }
    }
    setActiveTopicId(currentId);
  };

  const jumpToTopic = (topicId: string) => {
    const container = outputScrollRef.current;
    const target = container?.querySelector<HTMLElement>(`[data-toc-id="${topicId}"]`);
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setActiveTopicId(topicId);
  };

  React.useEffect(() => {
    if (tocItems.length > 0 && !tocItems.some((item) => item.id === activeTopicId)) {
      setActiveTopicId(tocItems[0].id);
    }
  }, [tocItems, activeTopicId]);

  React.useEffect(() => {
    if (selectedCase) {
      setHeavyMode(false);
      setDebateMode(false);
      setDebateRoundsOpen(false);
      setInspectionPanelOpen(false);
      setExternalDraft('');
      setMode(selectedCase.mode);
      setDocumentType(selectedCase.documentType || DOCUMENT_TYPES[0]);
      setTitle(selectedCase.title);
      setQuery(selectedCase.inputFacts);
      setIncidentDate(selectedCase.incidentDate || '');
      setIsDocumentImport(false);
      setOutput(selectedCase.outputMarkdown);
      setActiveCaseId(selectedCase.id);
      needsAutoSaveRef.current = false;
      setAutoSaveStatus('idle');
      setAutoSaveError('');
      setFollowups([]);
      setFollowupInput('');
      setStreamingFollowupAnswer('');
      setStreamingFollowupQuestion('');
      setStyleAudit(null);
      setContextMeta(null);
      setLlmMeta(null);
      setLlmUsage(null);
      setVerifiedCitations([]);
      setActiveCitationId(null);
      setAiVerification(null);
      setStyleNotice('');
      setFormError('');
      setApiError('');
    }
  }, [selectedCase]);

  const activeActsCount = acts.filter((a) => a.editionStatus !== 'archived').length;
  const totalArticles = acts.reduce((sum, a) => sum + a.articleCount, 0);
  const hasCustomCharter = charter.mode !== 'default' && charter.content.trim().length > 0;

  const guardUsageBeforeAction = (label: string, action: () => void): boolean => {
    if (!usageSummary) {
      action();
      return true;
    }
    if (usageSummary.percent >= 100 && !isOwner) {
      setApiError(
        'Достигнут 100% дневного ориентира лимита. Запросы временно заблокированы до сброса по Тихоокеанскому времени (America/Los_Angeles) или решения владельца.',
      );
      return false;
    }
    if (usageSummary.percent >= 90) {
      setPendingBudgetConfirm({
        label,
        percent: Math.round(usageSummary.percent),
        action,
      });
      return false;
    }
    action();
    return true;
  };

  const consumeSseStream = async (
    response: Response,
    handlers: {
      onStart?: (data: { provider?: string; model?: string }) => void;
      onProgress?: (data: { step?: number; totalSteps?: number; label?: string }) => void;
      onDelta?: (data: { text?: string }) => void;
      onDone?: (data: Record<string, unknown>) => void;
      onError?: (data: { error?: string }) => void;
    },
    signal?: AbortSignal,
  ) => {
    if (!response.body) {
      throw new Error('Сервер не вернул поток данных.');
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    const cancelReader = () => {
      void reader.cancel().catch(() => undefined);
    };
    signal?.addEventListener('abort', cancelReader, { once: true });

    try {
      while (true) {
        if (signal?.aborted) {
          throw new DOMException('Генерация остановлена пользователем.', 'AbortError');
        }
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split('\n\n');
        buffer = frames.pop() || '';

        for (const frame of frames) {
          if (!frame.trim()) continue;
          let eventName = 'message';
          const dataLines: string[] = [];
          for (const line of frame.split('\n')) {
            if (line.startsWith('event:')) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trim());
            }
          }
          if (dataLines.length === 0) continue;
          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
          } catch {
            continue;
          }
          if (eventName === 'start') handlers.onStart?.(parsed as { provider?: string; model?: string });
          else if (eventName === 'progress') handlers.onProgress?.(parsed as { step?: number; totalSteps?: number; label?: string });
          else if (eventName === 'delta') handlers.onDelta?.(parsed as { text?: string });
          else if (eventName === 'done') handlers.onDone?.(parsed);
          else if (eventName === 'error') handlers.onError?.(parsed as { error?: string });
        }
      }
      if (signal?.aborted) {
        throw new DOMException('Генерация остановлена пользователем.', 'AbortError');
      }
    } finally {
      signal?.removeEventListener('abort', cancelReader);
      reader.releaseLock();
    }
  };

  const handleImportTextFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    const allowedExtensions = /\.(txt|md|markdown|csv|json|log|xml)$/i;
    if (!allowedExtensions.test(file.name)) {
      setFormError('Поддерживаются текстовые файлы: TXT, MD, CSV, JSON, LOG и XML.');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setFormError('Файл слишком большой. Максимальный размер — 2 МБ.');
      return;
    }

    try {
      const importedText = (await file.text()).replace(/^\uFEFF/, '').trim();
      if (!importedText) {
        setFormError('Выбранный файл пустой.');
        return;
      }
      const combinedText = query.trim()
        ? `${query.trim()}\n\n--- Импортировано из файла: ${file.name} ---\n\n${importedText}`
        : importedText;
      if (combinedText.length > MAX_IMPORTED_DOCUMENT_CHARS) {
        setFormError(`После импорта текст превышает лимит ${MAX_IMPORTED_DOCUMENT_CHARS.toLocaleString('ru-RU')} символов. Сократите документ.`);
        return;
      }
      setQuery(combinedText);
      setIsDocumentImport(true);
      setFormError('');
    } catch {
      setFormError('Не удалось прочитать файл. Убедитесь, что это текстовый документ в кодировке UTF-8.');
    }
  };

  const hasActiveContent = Boolean(
    selectedCase ||
      activeCaseId ||
      title.trim() ||
      query.trim() ||
      incidentDate ||
      extraNotes.trim() ||
      externalDraft.trim() ||
      output.trim() ||
      followups.length > 0,
  );

  const handleNewCase = () => {
    if (loading || followupLoading || humanizing) return;
    setMode('analysis');
    setDocumentType(DOCUMENT_TYPES[0]);
    setHeavyMode(false);
    setDebateMode(false);
    setDebateRoundsOpen(false);
    setInspectionPanelOpen(false);
    setTitle('');
    setQuery('');
    setIncidentDate('');
    setIsDocumentImport(false);
    setExtraNotes('');
    setExternalDraft('');
    setOutput('');
    setActiveCaseId(undefined);
    setActiveTopicId(null);
    needsAutoSaveRef.current = false;
    setAutoSaveStatus('idle');
    setAutoSaveError('');
    setFollowups([]);
    setFollowupInput('');
    setStreamingFollowupAnswer('');
    setStreamingFollowupQuestion('');
    setStyleAudit(null);
    setContextMeta(null);
    setVerifiedCitations([]);
    setActiveCitationId(null);
    setAiVerification(null);
    setLlmMeta(null);
    setLlmUsage(null);
    setStyleNotice('');
    setFormError('');
    setApiError('');
    setSavedNotice(false);
    setCopied(false);
    setPendingBudgetConfirm(null);
    onClearSelectedCase?.();
  };

  const handleFillSample = () => {
    if (loading || followupLoading || humanizing) return;
    setIsDocumentImport(false);
    setIncidentDate('');
    setFormError('');
    setApiError('');
    setStyleNotice('');
    setSavedNotice(false);
    setCopied(false);
    setActiveCaseId(undefined);
    setActiveTopicId(null);
    needsAutoSaveRef.current = false;
    setAutoSaveStatus('idle');
    setAutoSaveError('');
    setOutput('');
    setFollowups([]);
    setFollowupInput('');
    setStreamingFollowupAnswer('');
    setStreamingFollowupQuestion('');
    setStyleAudit(null);
    setContextMeta(null);
    setVerifiedCitations([]);
    setActiveCitationId(null);
    setAiVerification(null);
    setLlmMeta(null);
    setLlmUsage(null);
    setHeavyMode(false);
    setDebateMode(false);
    setDebateRoundsOpen(false);
    setInspectionPanelOpen(false);
    setMode('analysis');
    setTitle('Жалоба на задержание без предъявления удостоверения');
    setQuery(
      'Истец указывает, что 07.12.2026 возле здания мэрии Los Santos был задержан сотрудником LSPD. По утверждению истца, сотрудник не представился, не показал жетон или удостоверение и не разъяснил правило Миранды до проведения первичного обыска. Ответчик заявляет, что гражданин находился в маске и пытался скрыться, но видеозапись с бодикамеры к материалам не приложена.',
    );
    setExtraNotes('Требуется оценить допустимость доказательств и указать, каких норм и материалов не хватает.');
    onClearSelectedCase?.();
  };

  const runAiCitationCheck = async (
    targetText: string,
    writerProvider: string | undefined,
    isAutoStrict: boolean,
  ) => {
    if (!targetText.trim()) return;
    setVerifyingCitations(true);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      const response = await authenticatedApiFetch('/api/verify-citations', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        body: JSON.stringify({
          chamberId,
          answerText: targetText,
          writerProvider: writerProvider || '',
          isAutoStrict,
          includeArchived,
          incidentDate: incidentDate || undefined,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        if (!isAutoStrict) {
          setApiError(data.error || 'Не удалось перепроверить ссылки.');
        } else {
          setAiVerification({
            items: [],
            message: data.error || 'Автоперепроверка временно недоступна.',
          });
        }
        return;
      }
      setAiVerification(data as AiVerificationResult);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Ошибка сети при перепроверке.';
      if (!isAutoStrict) {
        setApiError(msg);
      } else {
        setAiVerification({ items: [], message: msg });
      }
    } finally {
      setVerifyingCitations(false);
      void onRefreshUsage();
    }
  };

  const handleStopStreaming = () => {
    analyzeAbortRef.current?.abort();
  };

  const handleStopFollowup = () => {
    followupAbortRef.current?.abort();
  };

  const executeMainSubmit = async () => {
    const controller = new AbortController();
    analyzeAbortRef.current = controller;
    setLoading(true);
    setStreamingStatus('Подключение к модели...');
    needsAutoSaveRef.current = false;
    setAutoSaveStatus('idle');
    setAutoSaveError('');
    setOutput('');
    setInspectionPanelOpen(false);
    setStyleAudit(null);
    setContextMeta(null);
    setLlmMeta(null);
    setLlmUsage(null);
    setVerifiedCitations([]);
    setFollowups([]);
    setStreamingFollowupAnswer('');
    setStreamingFollowupQuestion('');

    let streamedLatestText = '';
    let receivedDone = false;

    try {
      const idToken = await auth.currentUser?.getIdToken();
      const response = await authenticatedApiFetch('/api/analyze-stream', {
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
          isDocumentImport,
          extraNotes,
          includeArchived,
          incidentDate: incidentDate || undefined,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errData = (await response.json().catch(() => ({}))) as { error?: string };
        setApiError(errData.error || 'Не удалось получить заключение от сервера.');
        return;
      }

      await consumeSseStream(response, {
        onStart: (info) => {
          if (info.model) {
            setStreamingStatus(`Генерация: ${info.model}...`);
          }
        },
        onDelta: (data) => {
          if (typeof data.text === 'string' && data.text.length > 0) {
            streamedLatestText = data.text;
            setOutput(data.text);
          }
        },
        onProgress: (progress) => {
          if (progress.label) setStreamingStatus(progress.label);
        },
        onDone: (rawDone) => {
          receivedDone = true;
          const result = rawDone as unknown as AnalyzeResponse & { aborted?: boolean };
          if (result.text) {
            setOutput(result.text);
            streamedLatestText = result.text;
          }
          setStyleAudit(result.styleAudit || null);
          setContextMeta(result.contextMeta || null);
          setVerifiedCitations(result.verifiedCitations || []);
          setLlmMeta(result.meta || null);
          setLlmUsage(result.usage || null);
          setActiveCaseId(undefined);
          if (!result.aborted && result.text) {
            needsAutoSaveRef.current = true;
          }

          if (strictMode && !result.aborted && result.text) {
            void runAiCitationCheck(result.text, result.meta?.provider, true);
          }
        },
        onError: (errData) => {
          setApiError(errData.error || 'Ошибка при генерации ответа.');
        },
      }, controller.signal);

      if (!receivedDone && streamedLatestText) {
        setOutput(streamedLatestText);
      }
    } catch (err) {
      if ((err instanceof DOMException && err.name === 'AbortError') || controller.signal.aborted) {
        // User clicked "Остановить" — keep partial output visible cleanly
        if (streamedLatestText) {
          setOutput(streamedLatestText);
          setStyleAudit(auditAiCliches(streamedLatestText));
        }
      } else {
        setApiError(
          err instanceof Error
            ? `Ошибка соединения с сервером: ${err.message}`
            : 'Ошибка соединения с сервером.',
        );
      }
    } finally {
      analyzeAbortRef.current = null;
      setLoading(false);
      setStreamingStatus('');
      void onRefreshUsage();
    }
  };

  const executeHeavyMode = async () => {
    const controller = new AbortController();
    analyzeAbortRef.current = controller;
    setLoading(true);
    setStreamingStatus(
      debateMode
        ? 'Подготовка раундов прений сторон...'
        : 'Подготовка единой базы НПА...',
    );
    needsAutoSaveRef.current = false;
    setAutoSaveStatus('idle');
    setAutoSaveError('');
    setDebateRoundsOpen(false);
    setInspectionPanelOpen(false);
    setStyleAudit(null);
    setContextMeta(null);
    setLlmMeta(null);
    setLlmUsage(null);
    setOutput('');
    setVerifiedCitations([]);
    setFollowups([]);
    setStreamingFollowupAnswer('');
    setStreamingFollowupQuestion('');

    try {
      const idToken = await auth.currentUser?.getIdToken();
      const response = await authenticatedApiFetch('/api/heavy-mode-stream', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        body: JSON.stringify({
          chamberId,
          query,
          isDocumentImport,
          extraNotes,
          externalDraft,
          includeArchived,
          incidentDate: incidentDate || undefined,
          debateMode,
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const errData = (await response.json().catch(() => ({}))) as { error?: string };
        setApiError(errData.error || 'Не удалось выполнить тяжёлый анализ.');
        return;
      }

      await consumeSseStream(
        response,
        {
          onStart: (info) => {
            if (info.model) {
              setStreamingStatus(`Запуск: ${info.model}...`);
            }
          },
          onProgress: (progress) => {
            if (progress.label) {
              setStreamingStatus(progress.label);
            }
          },
          onDone: (rawDone) => {
            const result = rawDone as unknown as AnalyzeResponse;
            const fullText = result.text || '';
            setOutput(fullText);
            setStyleAudit(result.styleAudit || null);
            setContextMeta(result.contextMeta || null);
            setVerifiedCitations(result.verifiedCitations || []);
            setLlmMeta(result.meta || null);
            setLlmUsage(result.usage || null);
            setActiveCaseId(undefined);
            if (fullText) needsAutoSaveRef.current = true;
            if (strictMode && fullText) {
              const { mainContent } = splitDebateOutput(fullText);
              void runAiCitationCheck(mainContent || fullText, result.meta?.provider, true);
            }
          },
          onError: (errData) => {
            setApiError(errData.error || 'Ошибка тяжёлого режима.');
          },
        },
        controller.signal,
      );
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError') && !controller.signal.aborted) {
        setApiError(
          err instanceof Error
            ? `Ошибка соединения с сервером: ${err.message}`
            : 'Ошибка соединения с сервером.',
        );
      }
    } finally {
      analyzeAbortRef.current = null;
      setLoading(false);
      setStreamingStatus('');
      void onRefreshUsage();
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    setApiError('');
    setSavedNotice(false);
    setStyleNotice('');
    setAiVerification(null);
    setActiveCitationId(null);

    if (query.trim().length < 5) {
      setFormError('Заполните фабулу ситуации, правовой вопрос или текст для анализа (минимум 5 символов).');
      return;
    }

    if (query.length > activeQueryLimit) {
      setFormError(`Текст превышает лимит ${activeQueryLimit.toLocaleString('ru-RU')} символов.`);
      return;
    }

    if (extraNotes.length > MAX_EXTRA_NOTES_CHARS) {
      setFormError(`Поле уточнений превышает лимит ${MAX_EXTRA_NOTES_CHARS.toLocaleString('ru-RU')} символов.`);
      return;
    }

    guardUsageBeforeAction('Запустить анализ по делу', () => {
      if (heavyMode) void executeHeavyMode();
      else void executeMainSubmit();
    });
  };

  const handleFollowupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedQuestion = followupInput.trim();
    if (!trimmedQuestion || trimmedQuestion.length < 2 || followupLoading || loading) return;

    guardUsageBeforeAction('Отправить уточняющий вопрос', () => {
      void executeFollowupSubmit(trimmedQuestion);
    });
  };

  const executeFollowupSubmit = async (trimmedQuestion: string) => {
    setApiError('');
    const controller = new AbortController();
    followupAbortRef.current = controller;
    setFollowupLoading(true);
    setStreamingFollowupQuestion(trimmedQuestion);
    setStreamingFollowupAnswer('');

    const historyPayload: Array<{ role: 'user' | 'model'; text: string }> = [
      { role: 'user', text: query.trim() },
      { role: 'model', text: output.trim() },
      ...followups.flatMap((turn) => [
        { role: 'user' as const, text: turn.question },
        { role: 'model' as const, text: turn.answer },
      ]),
    ];

    let latestFollowupText = '';
    let doneHandled = false;

    try {
      const idToken = await auth.currentUser?.getIdToken();
      const response = await authenticatedApiFetch('/api/followup-stream', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        body: JSON.stringify({
          chamberId,
          caseSummary: `${query.trim()}${extraNotes.trim() ? `\n${extraNotes.trim()}` : ''}`,
          history: historyPayload,
          question: trimmedQuestion,
          includeArchived,
          incidentDate: incidentDate || undefined,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errData = (await response.json().catch(() => ({}))) as { error?: string };
        setApiError(errData.error || 'Не удалось получить уточнение.');
        return;
      }

      await consumeSseStream(response, {
        onDelta: (data) => {
          if (typeof data.text === 'string') {
            latestFollowupText = data.text;
            setStreamingFollowupAnswer(data.text);
          }
        },
        onDone: (rawDone) => {
          doneHandled = true;
          const payload = rawDone as {
            text?: string;
            meta?: LlmResponseMeta | null;
            usage?: LlmUsageMeta | null;
            verifiedCitations?: VerifiedCitationRef[];
          };
          const finalAns = (payload.text || latestFollowupText).trim();
          if (finalAns) {
            setFollowups((prev) => [
              ...prev,
              {
                id: `fu_${Date.now()}`,
                question: trimmedQuestion,
                answer: finalAns,
                meta: payload.meta || null,
                usage: payload.usage || null,
                verifiedCitations: payload.verifiedCitations || [],
              },
            ]);
            setFollowupInput('');
            needsAutoSaveRef.current = true;
          }
          if (payload.meta) setLlmMeta(payload.meta);
          if (payload.usage && payload.usage.totalTokens > 0) setLlmUsage(payload.usage);
        },
        onError: (errData) => {
          setApiError(errData.error || 'Ошибка уточняющего запроса.');
        },
      }, controller.signal);

      if (!doneHandled && latestFollowupText.trim()) {
        setFollowups((prev) => [
          ...prev,
          {
            id: `fu_${Date.now()}`,
            question: trimmedQuestion,
            answer: latestFollowupText.trim(),
          },
        ]);
        setFollowupInput('');
        needsAutoSaveRef.current = true;
      }
    } catch (err) {
      if ((err instanceof DOMException && err.name === 'AbortError') || controller.signal.aborted) {
        if (latestFollowupText.trim()) {
          setFollowups((prev) => [
            ...prev,
            {
              id: `fu_${Date.now()}`,
              question: trimmedQuestion,
              answer: `${latestFollowupText.trim()}\n\n_[Генерация остановлена пользователем]_`,
            },
          ]);
          setFollowupInput('');
        }
      } else {
        setApiError(err instanceof Error ? err.message : 'Ошибка уточнения.');
      }
    } finally {
      followupAbortRef.current = null;
      setFollowupLoading(false);
      setStreamingFollowupAnswer('');
      setStreamingFollowupQuestion('');
      void onRefreshUsage();
    }
  };

  const getRawArchiveContent = (): string => {
    const base = output.trim();
    if (followups.length === 0) return base;
    const followupsSection = followups
      .map(
        (turn, i) =>
          `## Уточнение ${i + 1}: ${turn.question}\n\n${turn.answer}`,
      )
      .join('\n\n');
    if (debateRoundsContent) {
      return `${mainOutputContent}\n\n${followupsSection}\n\n---\n\n${DEBATE_ROUNDS_MARKER}\n\n${debateRoundsContent}`;
    }
    return `${base}\n\n${followupsSection}`;
  };

  const getFullExportContent = (): string => {
    return stripDebateMarkers(getRawArchiveContent());
  };

  const handleHumanize = async () => {
    const targetText = mainOutputContent || output;
    if (!targetText.trim() || humanizing) return;
    setApiError('');
    setStyleNotice('');

    // Free local regex pre-check before touching the API or quota
    const localAudit = auditAiCliches(targetText);
    if (localAudit.clean) {
      setStyleAudit(localAudit);
      setStyleNotice('Текст чистый');
      return;
    }

    guardUsageBeforeAction('Отредактировать стиль через модель проверки', () => {
      void executeHumanize();
    });
  };

  const executeHumanize = async () => {
    const targetText = mainOutputContent || output;
    setHumanizing(true);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      const response = await authenticatedApiFetch('/api/humanize', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        body: JSON.stringify({ text: targetText, chamberId }),
      });
      const data = await response.json();
      if (!response.ok) {
        setApiError(data.error || 'Не удалось доработать стиль текста.');
        return;
      }
      const nextMain = String(data.text || '').trim();
      setOutput(
        debateRoundsContent
          ? `${nextMain}\n\n---\n\n${DEBATE_ROUNDS_MARKER}\n\n${debateRoundsContent}`
          : nextMain,
      );
      setStyleAudit(data.styleAudit);
      if (data.integrityRejected) {
        setStyleNotice(data.message || 'Редактура отклонена: исходный текст сохранён без изменений.');
        if (data.meta) {
          setLlmMeta(data.meta as LlmResponseMeta);
        }
        if (data.usage && (data.usage as LlmUsageMeta).totalTokens > 0) {
          setLlmUsage(data.usage as LlmUsageMeta);
        }
        return;
      }
      if (data.alreadyClean) {
        setStyleNotice(data.message || 'Текст чистый');
        return;
      }
      needsAutoSaveRef.current = true;
      if (data.meta) {
        setLlmMeta(data.meta as LlmResponseMeta);
      }
      if (data.usage && (data.usage as LlmUsageMeta).totalTokens > 0) {
        setLlmUsage(data.usage as LlmUsageMeta);
      }
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Ошибка сети при редактуре стиля.');
    } finally {
      setHumanizing(false);
      void onRefreshUsage();
    }
  };

  const handleCopy = async () => {
    const fullText = getFullExportContent();
    if (!fullText) return;
    try {
      await navigator.clipboard.writeText(fullText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback ignored
    }
  };

  const handleDownloadTxt = () => {
    const fullText = getFullExportContent();
    if (!fullText) return;
    const blob = new Blob([fullText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${(title.trim() || 'zaklyuchenie-orlando').replace(/[^\wа-яА-ЯёЁ-]+/g, '_')}.txt`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadDocx = async () => {
    const fullText = getFullExportContent();
    if (!fullText || exportingFormat) return;
    setApiError('');
    setExportingFormat('docx');
    try {
      await exportAnalysisToDocx({
        title,
        mode,
        documentType: mode === 'document' ? documentType : undefined,
        content: fullText,
      });
    } catch (err) {
      setApiError(err instanceof Error ? `Ошибка экспорта .docx: ${err.message}` : 'Ошибка экспорта .docx.');
    } finally {
      setExportingFormat(null);
    }
  };

  const handleDownloadPdf = async () => {
    const fullText = getFullExportContent();
    if (!fullText || exportingFormat) return;
    setApiError('');
    setExportingFormat('pdf');
    try {
      await exportAnalysisToPdf({
        title,
        mode,
        documentType: mode === 'document' ? documentType : undefined,
        content: fullText,
      });
    } catch (err) {
      setApiError(err instanceof Error ? `Ошибка экспорта PDF: ${err.message}` : 'Ошибка экспорта PDF.');
    } finally {
      setExportingFormat(null);
    }
  };

  const saveToArchive = async (silent: boolean) => {
    const fullText = getRawArchiveContent();
    if (!fullText || saving) return;
    setSaving(true);
    if (silent) {
      setAutoSaveStatus('saving');
      setAutoSaveError('');
    } else {
      setApiError('');
    }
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
        incidentDate: incidentDate || undefined,
        outputMarkdown: fullText,
        citedActs: contextMeta?.includedActTitles || [],
        matchedRefs: contextMeta?.matchedRefs,
      });
      setActiveCaseId(saved.id);
      setTitle(saved.title);
      if (silent) {
        setAutoSaveStatus('saved');
      }
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2500);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Ошибка сохранения в архив.';
      if (silent) {
        setAutoSaveStatus('error');
        setAutoSaveError(message);
      } else {
        setApiError(message);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSave = () => {
    void saveToArchive(false);
  };

  // Runs after generation / follow-up / style edit finish and the latest text is in state.
  React.useEffect(() => {
    if (!needsAutoSaveRef.current) return;
    if (!autoSave || !canEditArchive) {
      needsAutoSaveRef.current = false;
      return;
    }
    if (loading || followupLoading || humanizing || saving) return;
    if (!output.trim()) return;
    needsAutoSaveRef.current = false;
    void saveToArchive(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, followupLoading, humanizing, saving, output, followups, autoSave, canEditArchive]);

  return (
    <section aria-label="Рабочее место аналитика" className="space-y-6">
      {/* Workspace Toolbar */}
      <div className="mx-auto flex w-full max-w-[1500px] flex-col lg:flex-row lg:items-center justify-between gap-4 px-4 sm:px-8 lg:px-10 pb-4 border-b border-slate-200 dark:border-[#2A2A33]">
        <div className="min-w-0 lg:pl-4 xl:pl-8">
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
            const active = !heavyMode && mode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => { setMode(opt.id); setHeavyMode(false); }}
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
          <button
            type="button"
            role="tab"
            aria-selected={heavyMode}
            onClick={() => setHeavyMode(true)}
            className={`px-3 py-1.5 text-xs sm:text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${heavyMode
              ? 'bg-[#D9165E] text-white shadow-xs'
              : 'text-slate-600 dark:text-[#A1A1AA] hover:text-slate-900 dark:hover:text-white'}`}
          >
            Тяжёлый режим
          </button>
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
      <div className="grid grid-cols-1 lg:grid-cols-[clamp(280px,23vw,360px)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)] gap-3 items-stretch min-h-0 min-w-0 lg:h-[calc(100dvh-190px)] lg:min-h-0">
        {/* Left: Input Form */}
        <form
          onSubmit={handleSubmit}
          noValidate
          className="min-w-0 lg:col-start-1 lg:row-start-1 lg:h-full lg:min-h-0 lg:overflow-y-auto bg-white dark:bg-[#1B1B20] border border-slate-200 dark:border-[#2A2A33] rounded-lg p-5 flex flex-col justify-between gap-4"
        >
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Материалы дела и запрос
              </h2>
              <div className="flex items-center gap-3 shrink-0">
                <button
                  type="button"
                  onClick={handleNewCase}
                  disabled={!hasActiveContent || loading || followupLoading || humanizing}
                  title={hasActiveContent ? 'Очистить текущее дело и начать с чистого листа' : 'Поля уже пусты'}
                  className={`text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                    hasActiveContent
                      ? 'underline underline-offset-2 text-[#D9165E] dark:text-[#F43F85] hover:text-[#B0104B] dark:hover:text-[#FB7185] disabled:opacity-50'
                      : 'text-slate-400 dark:text-[#52525B] cursor-not-allowed'
                  }`}
                >
                  Новое дело
                </button>
                <button
                  type="button"
                  onClick={handleFillSample}
                  disabled={loading || followupLoading || humanizing}
                  className="text-xs font-medium text-slate-600 dark:text-[#A1A1AA] hover:text-[#D9165E] dark:hover:text-[#F43F85] disabled:opacity-50 underline underline-offset-2 whitespace-nowrap shrink-0"
                >
                  Пример фабулы
                </button>
              </div>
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
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label htmlFor="case-facts" className="block text-xs font-medium text-slate-700 dark:text-[#D4D4D8]">
                  {mode === 'consultation'
                    ? 'Текст проекта документа или позиции *'
                    : 'Обстоятельства дела, доводы и доказательства *'}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    ref={importFileRef}
                    type="file"
                    accept=".txt,.md,.markdown,.csv,.json,.log,.xml,text/plain,text/markdown,text/csv,application/json,application/xml"
                    className="hidden"
                    onChange={handleImportTextFile}
                  />
                  <button
                    type="button"
                    onClick={() => importFileRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-[#3A3A45] px-2.5 py-1.5 text-[11px] font-medium text-slate-700 dark:text-[#D4D4D8] hover:bg-slate-100 dark:hover:bg-[#25252C] transition-colors"
                  >
                    <Upload size={13} />
                    Импортировать файл
                  </button>
                </div>
                {query.length > 0 && (
                  <span
                    className={`font-mono-tabular text-[11px] ${
                      query.length >= MAX_QUERY_CHARS
                        ? 'text-red-600 dark:text-red-400 font-medium'
                        : 'text-slate-400 dark:text-[#71717A]'
                    }`}
                  >
                    {query.length.toLocaleString('ru-RU')} / {activeQueryLimit.toLocaleString('ru-RU')}
                  </span>
                )}
              </div>
              <textarea
                id="case-facts"
                rows={10}
                required
                maxLength={activeQueryLimit}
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
              {isDocumentImport && (
                <p className="mt-1 text-[11px] text-slate-500 dark:text-[#9CA3AF]">
                  Для импортированного документа действует расширенный лимит — до 100 000 символов.
                </p>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label htmlFor="case-notes" className="block text-xs font-medium text-slate-700 dark:text-[#D4D4D8]">
                  Уточнения или реквизиты (необязательно)
                </label>
                {extraNotes.length > 0 && (
                  <span
                    className={`font-mono-tabular text-[11px] ${
                      extraNotes.length >= MAX_EXTRA_NOTES_CHARS
                        ? 'text-red-600 dark:text-red-400 font-medium'
                        : 'text-slate-400 dark:text-[#71717A]'
                    }`}
                  >
                    {extraNotes.length.toLocaleString('ru-RU')} / {MAX_EXTRA_NOTES_CHARS.toLocaleString('ru-RU')}
                  </span>
                )}
              </div>
              <textarea
                id="case-notes"
                rows={3}
                maxLength={MAX_EXTRA_NOTES_CHARS}
                value={extraNotes}
                onChange={(e) => {
                  setExtraNotes(e.target.value);
                  if (formError) setFormError('');
                }}
                placeholder="Дата, состав суда, номера статей..."
                className="w-full px-3 py-2 text-sm bg-white dark:bg-[#131317] border border-slate-300 dark:border-[#2E2E38] rounded-md text-slate-900 dark:text-[#F3F4F6] placeholder:text-slate-400 dark:placeholder:text-[#71717A] focus:outline-none focus:ring-2 focus:ring-[#D9165E]/20 focus:border-[#D9165E] resize-y"
              />
            </div>

            {heavyMode && (
              <div>
                <label htmlFor="external-draft" className="block text-xs font-medium text-slate-700 dark:text-[#D4D4D8] mb-1.5">
                  Черновик от другой нейросети (необязательно)
                </label>
                <textarea
                  id="external-draft"
                  rows={5}
                  maxLength={30_000}
                  value={externalDraft}
                  onChange={(e) => setExternalDraft(e.target.value)}
                  placeholder="Вставьте сторонний проект или заключение. Судья проверит его критически."
                  className="w-full px-3 py-2 text-sm leading-relaxed bg-white dark:bg-[#131317] border border-slate-300 dark:border-[#2E2E38] rounded-md text-slate-900 dark:text-[#F3F4F6] placeholder:text-slate-400 dark:placeholder:text-[#71717A] focus:outline-none focus:ring-2 focus:ring-[#D9165E]/20 focus:border-[#D9165E] resize-y"
                />
                <p className="mt-1 text-[11px] text-slate-500 dark:text-[#9CA3AF]">
                  Отдельный вход для судьи; позиции истца и ответчика друг от друга изолированы.
                </p>
              </div>
            )}

            <div className="space-y-2">
              <div>
                <label htmlFor="incident-date" className="block text-xs font-medium text-slate-700 dark:text-[#D4D4D8] mb-1.5">
                  Дата события (для выбора применимой редакции)
                </label>
                <input
                  id="incident-date"
                  type="date"
                  value={incidentDate}
                  disabled={Boolean(output) || loading || followupLoading}
                  onChange={(e) => setIncidentDate(e.target.value)}
                  className="w-full max-w-xs px-3 py-2 text-sm bg-white dark:bg-[#131317] border border-slate-300 dark:border-[#2E2E38] rounded-md text-slate-900 dark:text-[#F3F4F6] focus:outline-none focus:border-[#D9165E] disabled:opacity-50 disabled:cursor-not-allowed"
                />
                <p className="mt-1 text-[11px] text-slate-500 dark:text-[#9CA3AF]">
                  Укажите дату до запуска анализа. Будут выбраны только редакции с заполненным интервалом действия и источником дат. После получения ответа дата блокируется, чтобы не приписать готовому заключению другой временной срез.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <input
                  id="include-archived"
                  type="checkbox"
                  checked={includeArchived}
                  disabled={Boolean(incidentDate)}
                  onChange={(e) => setIncludeArchived(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 dark:border-[#3A3A46] accent-[#D9165E]"
                />
                <label htmlFor="include-archived" className="text-xs text-slate-700 dark:text-[#A1A1AA]">
                  Учитывать архивные редакции актов (если дата события не указана)
                </label>
              </div>
              <div className="flex items-center gap-2">
                <input
                  id="strict-mode"
                  type="checkbox"
                  checked={strictMode}
                  onChange={(e) => setStrictMode(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 dark:border-[#3A3A46] accent-[#D9165E]"
                />
                <label htmlFor="strict-mode" className="text-xs text-slate-700 dark:text-[#A1A1AA]">
                  Строгий режим (автоперепроверка норм отдельной моделью)
                </label>
              </div>
              {canEditArchive && (
                <div className="flex items-center gap-2">
                  <input
                    id="auto-save-archive"
                    type="checkbox"
                    checked={autoSave}
                    onChange={(e) => handleToggleAutoSave(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 dark:border-[#3A3A46] accent-[#D9165E]"
                  />
                  <label htmlFor="auto-save-archive" className="text-xs text-slate-700 dark:text-[#A1A1AA]">
                    Автоматически сохранять результат в архив
                  </label>
                </div>
              )}
              {heavyMode && (
                <div className="space-y-1 pt-0.5">
                  <div className="flex items-center gap-2">
                    <input
                      id="debate-mode"
                      type="checkbox"
                      checked={debateMode}
                      onChange={(e) => setDebateMode(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 dark:border-[#3A3A46] accent-[#D9165E]"
                    />
                    <label htmlFor="debate-mode" className="text-xs font-medium text-slate-800 dark:text-[#E4E4E7]">
                      Режим прений сторон
                    </label>
                  </div>
                  <p className="pl-6 text-[11px] leading-snug text-slate-500 dark:text-[#9CA3AF]">
                    2 цикла обмена позициями, финальные заключения и двойная самопроверка судьи (повышенный расход лимита).
                  </p>
                </div>
              )}
            </div>

            {/* Actual token usage returned by the model provider */}
            <div
              className="p-2.5 rounded-md bg-slate-50 dark:bg-[#131317] border border-slate-200 dark:border-[#2A2A33] space-y-2 text-xs"
              aria-live="polite"
              aria-label="Фактический расход токенов"
            >
              <div className="flex items-center justify-between gap-2 text-slate-600 dark:text-[#A1A1AA]">
                <span className="font-medium">Фактически затраченные ресурсы:</span>
                <span className="font-medium text-slate-900 dark:text-white">
                  {loading ? 'в процессе' : llmUsage ? 'по ответу модели' : 'нет данных'}
                </span>
              </div>
              {llmUsage && llmUsage.totalTokens > 0 ? (
                <>
                  <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 font-mono-tabular">
                    <div className="text-slate-500 dark:text-[#9CA3AF]">Вход:</div>
                    <div className="text-right text-slate-900 dark:text-white">{llmUsage.promptTokens.toLocaleString('ru-RU')}</div>
                    <div className="text-slate-500 dark:text-[#9CA3AF]">Из кэша:</div>
                    <div className="text-right text-slate-900 dark:text-white">{llmUsage.cachedTokens.toLocaleString('ru-RU')}</div>
                    <div className="text-slate-500 dark:text-[#9CA3AF]">Выход:</div>
                    <div className="text-right text-slate-900 dark:text-white">{llmUsage.candidatesTokens.toLocaleString('ru-RU')}</div>
                    <div className="font-semibold text-slate-700 dark:text-[#D4D4D8]">Всего:</div>
                    <div className="text-right font-semibold text-slate-900 dark:text-white">{llmUsage.totalTokens.toLocaleString('ru-RU')}</div>
                  </div>
                  <p className="text-[11px] leading-snug text-slate-500 dark:text-[#9CA3AF]">
                    Значения получены от провайдера после завершения запроса; приблизительная оценка до запуска не используется.
                  </p>
                </>
              ) : (
                <p className="text-[11px] leading-snug text-slate-500 dark:text-[#9CA3AF]">
                  {loading
                    ? 'Анализ выполняется. Фактическая статистика появится после ответа модели.'
                    : 'Статистика появится здесь после завершённого анализа. Для ранее сохранённых дел данные о расходе не сохранялись.'}
                </p>
              )}
            </div>

            {formError && (
              <p role="alert" className="text-xs font-medium text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800/60 rounded-md px-3 py-2">
                {formError}
              </p>
            )}

            {pendingBudgetConfirm && (
              <div
                role="dialog"
                aria-label="Подтверждение отправки при почти исчерпанном лимите"
                className="p-3 rounded-md bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-700/70 space-y-2.5 text-xs text-amber-950 dark:text-amber-100"
              >
                <p className="font-medium">
                  Лимит почти исчерпан ({pendingBudgetConfirm.percent}%). Отправить «{pendingBudgetConfirm.label}»?
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const act = pendingBudgetConfirm.action;
                      setPendingBudgetConfirm(null);
                      act();
                    }}
                    className="px-3 py-1.5 font-medium text-white bg-[#D9165E] hover:bg-[#C01252] rounded"
                  >
                    Отправить всё равно
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingBudgetConfirm(null)}
                    className="px-3 py-1.5 font-medium text-slate-700 dark:text-[#D4D4D8] bg-white dark:bg-[#23232A] border border-slate-300 dark:border-[#3A3A46] rounded hover:bg-slate-100 dark:hover:bg-[#2D2D36]"
                  >
                    Отмена
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="pt-3 border-t border-slate-100 dark:border-[#272730] flex items-center justify-end gap-2">
            {loading ? (
              <button
                type="button"
                onClick={handleStopStreaming}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-red-600 hover:bg-red-700 dark:bg-red-600 dark:hover:bg-red-500 rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                <Square className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                Остановить
              </button>
            ) : (
              <button
                type="submit"
                className="w-full sm:w-auto px-5 py-2.5 text-sm font-medium text-white bg-[#D9165E] hover:bg-[#C01252] dark:bg-[#E11D67] dark:hover:bg-[#F02672] rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                {heavyMode
                  ? 'Запустить тяжёлый анализ'
                  : mode === 'document'
                  ? 'Подготовить проект акта'
                  : mode === 'consultation'
                  ? 'Проверить документ'
                  : 'Сформировать заключение'}
              </button>
            )}
          </div>
        </form>

        {/* Right: Output Document Sheet */}
        <div className="min-w-0 lg:col-start-2 lg:row-start-1 lg:h-full lg:min-h-0 lg:overflow-hidden bg-white dark:bg-[#1B1B20] border border-slate-200 dark:border-[#2A2A33] rounded-lg p-5 sm:p-6 flex flex-col min-h-0 h-full">
          <div className="flex flex-col flex-1 min-h-0">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 mb-4 border-b border-slate-200 dark:border-[#2A2A33]">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  {heavyMode
                    ? 'Тяжёлый правовой анализ'
                    : mode === 'document'
                    ? 'Проект судебного документа'
                    : mode === 'consultation'
                    ? 'Заключение по результатам проверки'
                    : 'Правовое заключение'}
                </h2>
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 dark:text-[#9CA3AF] mt-0.5">
                  {loading && streamingStatus && (
                    <span className="text-[#D9165E] dark:text-[#F43F85] font-medium">
                      {streamingStatus}
                    </span>
                  )}
                  {contextMeta && (
                    <span title="Сколько статей из базы реально передано нейросейти в этом запросе">
                      {contextMeta.usedFullCorpus
                        ? `Прочитана вся база: ${contextMeta.totalArticles ?? ''} ст. из ${contextMeta.includedActTitles.length} НПА`
                        : contextMeta.totalArticles
                        ? `Прочитано ${contextMeta.includedArticleCount ?? 0} из ${contextMeta.totalArticles} ст. (${contextMeta.includedActTitles.length} НПА)`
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

              {loading ? (
                <button
                  type="button"
                  onClick={handleStopStreaming}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                  Остановить
                </button>
              ) : output ? (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      guardUsageBeforeAction('Перепроверить ссылки на нормы', () => {
                        setInspectionPanelOpen(true);
                        void runAiCitationCheck(mainOutputContent || output, llmMeta?.provider, false);
                      });
                    }}
                    disabled={verifyingCitations || loading}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-[#D4D4D8] bg-slate-100 dark:bg-[#23232A] border border-slate-200 dark:border-[#343440] rounded-md hover:bg-slate-200/70 dark:hover:bg-[#2D2D36] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                  >
                    <ShieldCheck className={`w-3.5 h-3.5 ${verifyingCitations ? 'animate-pulse text-[#D9165E]' : ''}`} aria-hidden="true" />
                    {verifyingCitations ? 'Проверка...' : 'Перепроверить'}
                  </button>
                  {hasInspectionSection && (
                    <button
                      type="button"
                      aria-expanded={inspectionPanelOpen}
                      aria-controls="inspection-details-drawer"
                      onClick={() => setInspectionPanelOpen((prev) => !prev)}
                      title={
                        inspectionHealth
                          ? `${inspectionHealth.summaryText} — нажмите, чтобы ${inspectionPanelOpen ? 'свернуть' : 'показать'} детали`
                          : 'Детали проверки'
                      }
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                        inspectionPanelOpen
                          ? 'bg-slate-200/80 dark:bg-[#2D2D36] text-slate-900 dark:text-white border-slate-300 dark:border-[#454554]'
                          : 'bg-slate-100 dark:bg-[#23232A] text-slate-700 dark:text-[#D4D4D8] border-slate-200 dark:border-[#343440] hover:bg-slate-200/70 dark:hover:bg-[#2D2D36]'
                      }`}
                    >
                      {inspectionHealth && (
                        <span
                          aria-hidden="true"
                          className={`w-2 h-2 rounded-full shrink-0 ${inspectionDotToneClasses[inspectionHealth.tone]}`}
                        />
                      )}
                      <span>Детали проверки</span>
                      {inspectionPanelOpen ? (
                        <ChevronDown className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      )}
                    </button>
                  )}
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
                  <button
                    type="button"
                    onClick={() => void handleDownloadDocx()}
                    disabled={Boolean(exportingFormat)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-[#D4D4D8] bg-white dark:bg-[#23232A] border border-slate-300 dark:border-[#343440] rounded-md hover:bg-slate-50 dark:hover:bg-[#2D2D36] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    {exportingFormat === 'docx' ? '...' : '.docx'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDownloadPdf()}
                    disabled={Boolean(exportingFormat)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-[#D4D4D8] bg-white dark:bg-[#23232A] border border-slate-300 dark:border-[#343440] rounded-md hover:bg-slate-50 dark:hover:bg-[#2D2D36] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    {exportingFormat === 'pdf' ? '...' : 'PDF'}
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
              ) : null}
            </div>

            {canEditArchive && autoSaveStatus !== 'idle' && (
              <div
                role="status"
                className={`mb-3 text-xs ${
                  autoSaveStatus === 'error'
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-slate-500 dark:text-[#A1A1AA]'
                }`}
              >
                {autoSaveStatus === 'saving' && 'Сохраняю в архив...'}
                {autoSaveStatus === 'saved' && 'Сохранено в архив автоматически'}
                {autoSaveStatus === 'error' &&
                  `Не удалось сохранить автоматически${autoSaveError ? `: ${autoSaveError}` : ''}. Нажмите «В архив», чтобы повторить.`}
              </div>
            )}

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

            {loading && !output ? (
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
              <div className="flex-1 min-h-0 min-w-0 flex gap-3 overflow-hidden">
                <div
                  ref={outputScrollRef}
                  onScroll={handleOutputScroll}
                  className="flex-1 min-w-0 min-h-0 overflow-y-auto overscroll-contain pr-2 space-y-5 scroll-smooth"
                >
                <LegalOutputRenderer content={mainOutputContent} headingPrefix="main-output" />

                {debateRoundsContent && (
                  <section
                    aria-label="Ход прений сторон"
                    className="mt-6 pt-4 border-t border-slate-200 dark:border-[#2A2A33]"
                  >
                    <button
                      type="button"
                      aria-expanded={debateRoundsOpen}
                      onClick={() => setDebateRoundsOpen((prev) => !prev)}
                      className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-[#2A2A33] bg-slate-50 dark:bg-[#141418] hover:bg-slate-100 dark:hover:bg-[#1C1C22] text-left transition-colors"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {debateRoundsOpen ? (
                          <ChevronDown className="w-4 h-4 shrink-0 text-slate-500 dark:text-[#A1A1AA]" aria-hidden="true" />
                        ) : (
                          <ChevronRight className="w-4 h-4 shrink-0 text-slate-500 dark:text-[#A1A1AA]" aria-hidden="true" />
                        )}
                        <span className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-white truncate">
                          Ход прений сторон (раунды 1–2 и самопроверка судьи)
                        </span>
                      </div>
                      <span className="text-xs font-medium text-[#D9165E] dark:text-[#F43F85] whitespace-nowrap shrink-0">
                        {debateRoundsOpen ? 'Свернуть' : 'Развернуть'}
                      </span>
                    </button>

                    {debateRoundsOpen && (
                      <div className="mt-3 p-4 rounded-lg border border-slate-200 dark:border-[#2A2A33] bg-slate-50/70 dark:bg-[#141418]">
                        <LegalOutputRenderer content={debateRoundsContent} />
                      </div>
                    )}
                  </section>
                )}

                {/* Follow-up conversation thread (in-page state, compact context) */}
                {(followups.length > 0 || followupLoading) && (
                  <div className="pt-4 border-t border-slate-200 dark:border-[#2A2A33] space-y-4">
                    <div className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-[#9CA3AF]">
                      Уточнения по делу
                    </div>
                    {followups.map((turn) => (
                      <div
                        key={turn.id}
                        className="p-3.5 rounded-lg bg-slate-50 dark:bg-[#141418] border border-slate-200 dark:border-[#2A2A33] space-y-2.5"
                      >
                        <div className="text-xs font-semibold text-[#D9165E] dark:text-[#F43F85]">
                          Вопрос: {turn.question}
                        </div>
                        <LegalOutputRenderer content={turn.answer} />
                      </div>
                    ))}
                    {followupLoading && (
                      <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-[#141418] border border-slate-200 dark:border-[#2A2A33] space-y-2">
                        <div className="text-xs font-semibold text-[#D9165E] dark:text-[#F43F85]">
                          Вопрос: {streamingFollowupQuestion}
                        </div>
                        {streamingFollowupAnswer ? (
                          <LegalOutputRenderer content={streamingFollowupAnswer} />
                        ) : (
                          <p className="text-xs text-slate-500 dark:text-[#9CA3AF]">Формируется уточнение...</p>
                        )}
                      </div>
                    )}
                  </div>
                )}
                </div>
                {tocItems.length > 0 && (
                  <aside
                    aria-label="Быстрая навигация по ответу"
                    className="hidden lg:flex w-[clamp(7rem,18%,12rem)] shrink-0 min-h-0 flex-col border-l border-slate-200 dark:border-[#2A2A33] pl-3"
                  >
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-[#9CA3AF] mb-2">
                      Содержание
                    </div>
                    <nav className="min-h-0 overflow-y-auto overscroll-contain space-y-1 pr-1">
                      {tocItems.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => jumpToTopic(item.id)}
                          aria-current={activeTopicId === item.id ? 'location' : undefined}
                          title={item.title}
                          className={`block w-full rounded px-2 py-1.5 text-left text-[11px] leading-snug transition-colors break-words ${
                            activeTopicId === item.id
                              ? 'bg-[#D9165E]/10 text-[#D9165E] dark:text-[#F43F85] font-semibold'
                              : 'text-slate-600 dark:text-[#A1A1AA] hover:bg-slate-100 dark:hover:bg-[#272730]'
                          }`}
                          style={{ paddingLeft: `${8 + (item.level - 1) * 9}px` }}
                        >
                          {item.title}
                        </button>
                      ))}
                    </nav>
                  </aside>
                )}
              </div>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center text-center py-12 px-4">
                <FileText className="w-8 h-8 text-slate-300 dark:text-[#3A3A46] mb-3" aria-hidden="true" />
                <p className="text-sm text-slate-600 dark:text-[#A1A1AA] max-w-md">
                  Заполните фабулу дела или вставьте проект документа слева, чтобы получить разбор по базе НПА Orlando.
                </p>
              </div>
            )}

            {/* Follow-up Input Box */}
            {output && !loading && (
              <form
                onSubmit={handleFollowupSubmit}
                className="mt-3 pt-3 border-t border-slate-200 dark:border-[#2A2A33] flex flex-col sm:flex-row gap-2 shrink-0"
              >
                <label htmlFor="followup-input" className="sr-only">
                  Уточнить по делу
                </label>
                <input
                  id="followup-input"
                  type="text"
                  maxLength={6000}
                  value={followupInput}
                  disabled={followupLoading}
                  onChange={(e) => setFollowupInput(e.target.value)}
                  placeholder="Уточнить по этому же делу (без повторной отправки всей базы)..."
                  className="flex-1 px-3 py-2 text-xs sm:text-sm bg-slate-50 dark:bg-[#131317] border border-slate-300 dark:border-[#2E2E38] rounded-md text-slate-900 dark:text-[#F3F4F6] placeholder:text-slate-400 dark:placeholder:text-[#71717A] focus:outline-none focus:ring-2 focus:ring-[#D9165E]/20 focus:border-[#D9165E]"
                />
                {followupLoading ? (
                  <button
                    type="button"
                    onClick={handleStopFollowup}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-medium text-white bg-red-600 hover:bg-red-700 rounded-md whitespace-nowrap shrink-0"
                  >
                    <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                    Остановить
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={followupInput.trim().length < 2}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-medium text-white bg-[#D9165E] hover:bg-[#C01252] dark:bg-[#E11D67] dark:hover:bg-[#F02672] rounded-md disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Send className="w-3.5 h-3.5" aria-hidden="true" />
                    Уточнить
                  </button>
                )}
              </form>
            )}
          </div>

          {/* Collapsed Bottom Status Circle (red / yellow / green) */}
          {hasInspectionSection && !inspectionPanelOpen && inspectionHealth && (
            <div className="mt-2.5 pt-2 border-t border-slate-200/80 dark:border-[#2A2A33] flex items-center justify-center shrink-0">
              <button
                type="button"
                onClick={() => setInspectionPanelOpen(true)}
                aria-label={`Открыть детали проверки: ${inspectionHealth.summaryText}`}
                title={`${inspectionHealth.summaryText} (нажмите, чтобы открыть детали проверки)`}
                className="group p-1 rounded-full hover:bg-slate-100 dark:hover:bg-[#23232A] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D9165E]/40"
              >
                <span
                  className={`block w-2.5 h-2.5 rounded-full transition-transform group-hover:scale-110 ${inspectionDotToneClasses[inspectionHealth.tone]}`}
                />
              </button>
            </div>
          )}

          {/* Collapsible Inspection Drawer (Citations, AI Verification, Style Audit, Tokens, Matched Norms) */}
          {hasInspectionSection && inspectionPanelOpen && (
            <section
              id="inspection-details-drawer"
              aria-label="Детали проверки заключения"
              className="mt-3 pt-3 border-t border-slate-200 dark:border-[#2A2A33] lg:max-h-[44%] flex flex-col min-h-0 shrink-0"
            >
              <div className="flex items-center justify-between gap-2 pb-2 shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  {inspectionHealth && (
                    <span
                      aria-hidden="true"
                      className={`w-2.5 h-2.5 rounded-full shrink-0 ${inspectionDotToneClasses[inspectionHealth.tone]}`}
                    />
                  )}
                  <span className="text-xs font-semibold text-slate-800 dark:text-[#E4E4E7] truncate">
                    {inspectionHealth ? inspectionHealth.label : 'Детали проверки'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setInspectionPanelOpen(false)}
                  className="text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-[#A1A1AA] dark:hover:text-white underline underline-offset-2 whitespace-nowrap shrink-0"
                >
                  Скрыть
                </button>
              </div>

              <div className="overflow-y-auto overscroll-contain pr-1 space-y-3 text-xs text-slate-600 dark:text-[#9CA3AF]">
                {!hasInspectionMetadata && (
                  <p className="text-slate-500 dark:text-[#9CA3AF]">
                    Для этого дела проверка норм и стиля в текущей сессии ещё не запускалась. Нажмите «Перепроверить» или «Убрать штампы ИИ» в шапке ответа.
                  </p>
                )}

                {/* Non-LLM Citation Verification Badges */}
                {verifiedCitations.length > 0 && (
                  <div className="space-y-2">
                    <div className="font-medium text-slate-700 dark:text-[#D4D4D8]">
                      Сверка ссылок на нормы: подтверждено дословно {verifiedCitations.filter((c) => c.status === 'verbatim').length} · требуют проверки {verifiedCitations.filter((c) => (c.status ? c.status !== 'verbatim' && c.status !== 'confirmed' : !c.found)).length} из {verifiedCitations.length}:
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {verifiedCitations.map((cit) => {
                        const status = cit.status || (cit.found ? 'confirmed' : 'missing');
                        const good = status === 'verbatim' || status === 'confirmed';
                        const warn = status === 'confirmed';
                        const tone = good
                          ? warn
                            ? 'bg-sky-500/10 hover:bg-sky-500/20 border-sky-500/30 text-sky-800 dark:text-sky-300'
                            : 'bg-emerald-500/10 hover:bg-emerald-500/20 border-emerald-500/30 text-emerald-800 dark:text-emerald-300'
                          : status === 'quote_mismatch' || status === 'not_in_prompt' || status === 'part_missing' || status === 'repealed' || status === 'ambiguous'
                          ? 'bg-amber-500/10 hover:bg-amber-500/20 border-amber-500/40 text-amber-900 dark:text-amber-300'
                          : 'bg-red-500/10 hover:bg-red-500/20 border-red-500/30 text-red-700 dark:text-red-300';
                        const label = CITATION_STATUS_LABELS[status];
                        const note = cit.statusNote && !good ? ` ${cit.statusNote}` : '';
                        return (
                          <button
                            key={cit.id}
                            type="button"
                            disabled={!cit.matchedContent}
                            aria-expanded={activeCitationId === cit.id}
                            title={`${label}.${note}`}
                            onClick={() =>
                              setActiveCitationId((prev) => (prev === cit.id ? null : cit.id))
                            }
                            className={`inline-flex items-center gap-1 px-2 py-1 rounded border font-medium transition-colors text-left ${tone} ${cit.matchedContent ? '' : 'cursor-default'}`}
                          >
                            {good ? (
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            ) : (
                              <XCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            )}
                            <span>
                              {cit.rawCitation}
                              {good ? '' : ` — ${label}`}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {activeCitationId &&
                      (() => {
                        const activeCit = verifiedCitations.find((c) => c.id === activeCitationId);
                        if (!activeCit || !activeCit.matchedContent) return null;
                        return (
                          <div className="p-3 rounded-md bg-slate-50 dark:bg-[#131317] border border-slate-200 dark:border-[#2E2E38] space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-slate-900 dark:text-white">
                                {activeCit.matchedActTitle} · {activeCit.matchedArticleLabel}
                                {activeCit.matchedHeading ? ` — ${activeCit.matchedHeading}` : ''}
                              </span>
                              <button
                                type="button"
                                onClick={() => setActiveCitationId(null)}
                                className="text-slate-500 hover:text-slate-800 dark:hover:text-white text-[11px] underline"
                              >
                                Скрыть
                              </button>
                            </div>
                            <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-slate-700 dark:text-[#D4D4D8] max-h-48 overflow-y-auto">
                              {activeCit.matchedContent}
                            </pre>
                          </div>
                        );
                      })()}
                  </div>
                )}

                {/* Independent AI Cross-Verification List */}
                {(verifyingCitations || aiVerification) && (
                  <div className="p-3 rounded-md bg-slate-50 dark:bg-[#131317] border border-slate-200 dark:border-[#2E2E38] space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-800 dark:text-[#E4E4E7]">
                        Перепроверка утверждений независимой моделью
                      </span>
                      {aiVerification?.meta && (
                        <span className="text-[11px] text-slate-500 dark:text-[#9CA3AF]">
                          Проверял: {aiVerification.meta.provider} ({aiVerification.meta.model})
                        </span>
                      )}
                    </div>

                    {verifyingCitations && (
                      <p className="text-slate-500 dark:text-[#9CA3AF]">
                        Сверяем утверждения со статьями из базы...
                      </p>
                    )}

                    {!verifyingCitations && aiVerification?.message && aiVerification.items.length === 0 && (
                      <p className="text-slate-500 dark:text-[#9CA3AF]">{aiVerification.message}</p>
                    )}

                    {!verifyingCitations && aiVerification && aiVerification.items.length > 0 && (
                      <ul className="space-y-1.5">
                        {aiVerification.items.map((item, idx) => (
                          <li
                            key={idx}
                            className="p-2 rounded bg-white dark:bg-[#1B1B20] border border-slate-200/80 dark:border-[#2A2A33] space-y-1"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium ${
                                  item.verdict === 'confirmed'
                                    ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300'
                                    : item.verdict === 'contradicts'
                                    ? 'bg-red-500/15 text-red-700 dark:text-red-300'
                                    : 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                                }`}
                              >
                                {item.verdict === 'confirmed'
                                  ? 'Подтверждается текстом статьи'
                                  : item.verdict === 'contradicts'
                                  ? 'Статья говорит иное'
                                  : 'Не подтверждается'}
                              </span>
                              <span className="font-semibold text-slate-900 dark:text-white">
                                {item.norm}
                              </span>
                            </div>
                            <p className="text-slate-700 dark:text-[#D4D4D8]">{item.claim}</p>
                            <p className="text-[11px] text-slate-500 dark:text-[#9CA3AF]">{item.comment}</p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                {(styleAudit || styleNotice) && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    {styleAudit && (
                      <>
                        <span className={styleAudit.clean ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-amber-700 dark:text-amber-300 font-medium'}>
                          {styleAudit.clean
                            ? 'Стиль: клише не обнаружены'
                            : `Найдены маркеры ИИ (${styleAudit.foundCliches.join(', ') || 'избыток тире'})`}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular">Слов: {styleAudit.wordCount}</span>
                      </>
                    )}
                    {styleNotice && (
                      <>
                        {styleAudit && <span aria-hidden="true">·</span>}
                        <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                          {styleNotice}
                        </span>
                      </>
                    )}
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
            </section>
          )}
        </div>
      </div>
    </section>
  );
};
