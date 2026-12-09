import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { createServer as createViteServer } from 'vite';
import {
  buildLegalContext,
  DEFAULT_RETRIEVAL_CONTEXT_CHARS,
} from './src/utils/legalRetriever';
import {
  auditAiCliches,
  extractRewrittenParagraphBlocks,
  findProblematicParagraphs,
  reassembleParagraphs,
} from './src/utils/antiAiStyle';
import {
  buildAnalyzeUserPrompt,
  buildFollowupSystemInstruction,
  buildFollowupUserPrompt,
  buildSystemInstruction,
  formatPartialStructuredAnalysisToMarkdown,
  formatStructuredAnalysisToMarkdown,
  resolveGenerationProfile,
  ANALYSIS_RESPONSE_SCHEMA,
} from './server/legalPrompt';
import {
  verifyCitationsAgainstPromptContext,
  type PassedArticleSegment,
} from './src/utils/citationVerifier';
import {
  buildCitationVerificationPrompt,
  CITATION_CHECK_RESPONSE_SCHEMA,
  parseAiVerificationJson,
} from './server/citationCheckAi';
import {
  fetchChamberAllowExternalAi,
  verifyAnalyzeAccess,
  verifyOwnerAccess,
} from './server/authGuard';
import {
  getChamberActsCached,
  invalidateChamberActsCache,
} from './server/lawsCache';
import {
  checkUserDailyLimit,
  consumeUserDailyRequest,
} from './server/rateLimit';
import {
  generateStreamWithRouter,
  generateWithRouter,
  getPublicLlmOverview,
  LlmClientFatalError,
  LlmExhaustedError,
  loadLlmConfig,
  testExternalSlotConnection,
  type LlmUsage,
} from './server/llm';
import {
  readAuditLogsForChamber,
  writeAuditLogEntry,
} from './server/firebaseAdmin';
import {
  getDailyUsageSummary,
  recordQuotaHit429,
  recordUsageSuccess,
} from './server/usageTracker';
import type { AnalysisMode, CharterConfig, LawAct } from './src/types/legal';

const app = express();
app.use(express.json({ limit: '2mb' }));

const PORT = Number(process.env.PORT) || 3000;
const MAX_QUERY_CHARS = 30_000;
const MAX_IMPORTED_DOCUMENT_CHARS = 100_000;
const MAX_EXTRA_NOTES_CHARS = 30_000;

function getRetrievalMaxChars(): number {
  const parsed = Number(process.env.LEGAL_CONTEXT_MAX_CHARS);
  if (!Number.isFinite(parsed) || parsed < 15_000 || parsed > 80_000) {
    return DEFAULT_RETRIEVAL_CONTEXT_CHARS;
  }
  return Math.floor(parsed);
}

app.get('/api/health', (_req, res) => {
  const cfg = loadLlmConfig();
  res.json({
    ok: true,
    hasApiKey: Boolean(cfg.geminiApiKey),
    hasBackupKey: Boolean(cfg.geminiApiKeyBackup),
    models: {
      main: cfg.modelMain,
      fallback: cfg.modelFallback,
      check: cfg.modelCheck,
    },
  });
});

app.get('/api/usage', async (req, res) => {
  const accessCheck = await verifyAnalyzeAccess(req.headers.authorization, {
    requireAnalyzePermission: false,
  });
  if (!accessCheck.ok) {
    res.status(accessCheck.status).json({ error: accessCheck.error });
    return;
  }

  const isOwner = accessCheck.isPrimaryOwner || accessCheck.isFullOwner;
  const rawPromptChars = Number(req.query.promptChars);
  const promptChars =
    Number.isFinite(rawPromptChars) && rawPromptChars >= 0
      ? Math.min(200_000, Math.floor(rawPromptChars))
      : 0;
  const rawMode = typeof req.query.mode === 'string' ? req.query.mode : 'analysis';
  const mode: AnalysisMode =
    rawMode === 'document' || rawMode === 'consultation' ? rawMode : 'analysis';

  const summary = await getDailyUsageSummary({
    isOwner,
    promptChars,
    mode,
    retrievalBudgetChars: getRetrievalMaxChars(),
  });
  res.json(summary);
});

async function checkGlobalDailyBudgetGate(
  isOwner: boolean,
): Promise<{ allowed: true } | { allowed: false; error: string }> {
  if (isOwner) return { allowed: true };
  const summary = await getDailyUsageSummary({ isOwner: false });
  if (summary.percent >= 100) {
    return {
      allowed: false,
      error:
        'Достигнут общий дневной ориентир лимита (100%). Запросы временно ограничены до сброса по Тихоокеанскому времени (America/Los_Angeles) или подтверждения владельца.',
    };
  }
  return { allowed: true };
}

app.get('/api/llm/slots', async (req, res) => {
  const accessCheck = await verifyOwnerAccess(req.headers.authorization);
  if (!accessCheck.ok) {
    res.status(accessCheck.status).json({ error: accessCheck.error });
    return;
  }
  res.json(getPublicLlmOverview());
});

app.post('/api/llm/test-slot', async (req, res) => {
  const accessCheck = await verifyOwnerAccess(req.headers.authorization);
  if (!accessCheck.ok) {
    res.status(accessCheck.status).json({ error: accessCheck.error });
    return;
  }

  const slotNumber = Number((req.body as { slot?: unknown })?.slot);
  if (slotNumber !== 1 && slotNumber !== 2 && slotNumber !== 3) {
    res.status(400).json({ error: 'Укажите номер слота: 1, 2 или 3.' });
    return;
  }

  const cfg = loadLlmConfig();
  const targetSlot = cfg.externalSlots.find((s) => s.slot === slotNumber);
  if (!targetSlot) {
    res.status(404).json({ error: 'Слот не найден.' });
    return;
  }

  const result = await testExternalSlotConnection(targetSlot);
  res.json(result);
});

app.get('/api/chambers/acts', async (req, res) => {
  const accessCheck = await verifyAnalyzeAccess(req.headers.authorization, {
    requireAnalyzePermission: false,
  });
  if (!accessCheck.ok) {
    res.status(accessCheck.status).json({ error: accessCheck.error });
    return;
  }
  if (!accessCheck.canReadLaws) {
    res.status(403).json({ error: 'Недостаточно прав для просмотра законодательной базы.' });
    return;
  }

  const requestedChamberId = typeof req.query.chamberId === 'string' ? req.query.chamberId : '';
  const effectiveChamberId =
    accessCheck.chamberId ||
    (accessCheck.isPrimaryOwner ? requestedChamberId : '');
  if (
    !effectiveChamberId ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(effectiveChamberId) ||
    (accessCheck.chamberId && requestedChamberId && requestedChamberId !== accessCheck.chamberId)
  ) {
    res.status(403).json({ error: 'Нет доступа к законодательной базе этой палаты.' });
    return;
  }

  try {
    // Reuse the same server-side cache as AI analysis instead of making every browser
    // download every act and chunk directly from Firestore on each new session.
    const acts = await getChamberActsCached(effectiveChamberId, accessCheck.idToken);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ acts });
  } catch (err) {
    console.error('Failed to load chamber acts:', err instanceof Error ? err.message : String(err));
    res.status(503).json({ error: 'Не удалось загрузить законодательную базу. Повторите попытку позже.' });
  }
});

app.post('/api/chambers/invalidate-cache', async (req, res) => {
  const accessCheck = await verifyAnalyzeAccess(req.headers.authorization, {
    requireAnalyzePermission: false,
  });
  if (!accessCheck.ok) {
    res.status(accessCheck.status).json({ error: accessCheck.error });
    return;
  }

  const { chamberId = '' } = req.body as { chamberId?: string };
  const targetChamberId =
    accessCheck.chamberId ||
    (accessCheck.isPrimaryOwner && typeof chamberId === 'string' ? chamberId : '');

  if (targetChamberId && (!chamberId || targetChamberId === chamberId || accessCheck.isPrimaryOwner)) {
    invalidateChamberActsCache(chamberId || targetChamberId);
  }
  res.json({ ok: true });
});

app.post('/api/analyze', async (req, res) => {
  try {
    const accessCheck = await verifyAnalyzeAccess(req.headers.authorization);
    if (!accessCheck.ok) {
      res.status(accessCheck.status).json({ error: accessCheck.error });
      return;
    }

    const {
      chamberId: requestedChamberId = '',
      mode = 'analysis',
      documentType = '',
      query = '',
      isDocumentImport = false,
      extraNotes = '',
      includeArchived = false,
      charter = null,
    } = req.body as {
      chamberId?: string;
      mode?: AnalysisMode;
      documentType?: string;
      query?: string;
      isDocumentImport?: boolean;
      extraNotes?: string;
      includeArchived?: boolean;
      charter?: Partial<CharterConfig> | null;
    };

    if (!query || typeof query !== 'string' || query.trim().length < 5) {
      res.status(400).json({
        error: 'Опишите правовую ситуацию, вопрос или текст для проверки (минимум 5 символов).',
      });
      return;
    }

    const queryLimit = isDocumentImport === true ? MAX_IMPORTED_DOCUMENT_CHARS : MAX_QUERY_CHARS;
    if (query.length > queryLimit) {
      res.status(400).json({
        error: `Основной запрос превышает лимит ${queryLimit.toLocaleString('ru-RU')} символов.`,
      });
      return;
    }

    if (typeof extraNotes === 'string' && extraNotes.length > MAX_EXTRA_NOTES_CHARS) {
      res.status(400).json({
        error: `Поле уточнений превышает лимит ${MAX_EXTRA_NOTES_CHARS.toLocaleString('ru-RU')} символов.`,
      });
      return;
    }

    const effectiveChamberId =
      accessCheck.chamberId ||
      (accessCheck.isPrimaryOwner && typeof requestedChamberId === 'string'
        ? requestedChamberId
        : '');

    if (!effectiveChamberId) {
      res.status(400).json({ error: 'Не определена рабочая палата для загрузки базы НПА.' });
      return;
    }

    const isOwner = accessCheck.isPrimaryOwner || accessCheck.isFullOwner;
    const budgetGate = await checkGlobalDailyBudgetGate(isOwner);
    if (!budgetGate.allowed) {
      res.status(429).json({ error: budgetGate.error });
      return;
    }

    const limitPreview = checkUserDailyLimit(accessCheck.uid, { isOwner });
    if (!limitPreview.allowed) {
      res.status(429).json({
        error: `Достигнут суточный лимит запросов (${limitPreview.limit} в сутки). Лимит обновится после 00:00 по Тихоокеанскому времени (America/Los_Angeles).`,
      });
      return;
    }

    // Server reads acts from Firestore using user's verified token and 5-minute updatedAt cache
    const chamberActs = await getChamberActsCached(
      effectiveChamberId,
      accessCheck.idToken,
    );

    const allowExternal = await fetchChamberAllowExternalAi(
      accessCheck.idToken,
      effectiveChamberId,
    );

    const retrievalMaxChars = getRetrievalMaxChars();
    const safeExtraNotes = typeof extraNotes === 'string' ? extraNotes : '';
    const contextResult = buildLegalContext(
      chamberActs,
      `${query}\n${safeExtraNotes}`,
      {
        maxContextChars: retrievalMaxChars,
        includeArchived: Boolean(includeArchived),
      },
    );

    const normalizedCharter =
      charter &&
      typeof charter.content === 'string' &&
      (charter.mode === 'custom_replace' || charter.mode === 'custom_append')
        ? {
            mode: charter.mode,
            title: String(charter.title || 'Пользовательский регламент').slice(0, 160),
            content: charter.content.slice(0, 80_000),
          }
        : null;

    const systemInstruction = buildSystemInstruction(mode, documentType, normalizedCharter);
    const userPrompt = buildAnalyzeUserPrompt({
      legalContextText: contextResult.contextText,
      userQuery: query,
      extraNotes: safeExtraNotes,
    });

    const profile = resolveGenerationProfile(mode, query);
    consumeUserDailyRequest(accessCheck.uid, { isOwner });

    const buildCompactPrompt = (maxInputTokens: number) => {
      const totalCharBudget = Math.floor(maxInputTokens * 2.1);
      const fixedChars =
        systemInstruction.length + query.length + safeExtraNotes.length + 1200;
      const availableContextChars = totalCharBudget - fixedChars;
      if (availableContextChars < 4000) {
        return null;
      }
      const compactContext = buildLegalContext(
        chamberActs,
        `${query}\n${safeExtraNotes}`,
        {
          maxContextChars: Math.min(retrievalMaxChars, availableContextChars),
          includeArchived: Boolean(includeArchived),
        },
      );
      return {
        system: systemInstruction,
        prompt: buildAnalyzeUserPrompt({
          legalContextText: compactContext.contextText,
          userQuery: query,
          extraNotes: safeExtraNotes,
        }),
      };
    };

    const tryStructuredAnalysis = mode === 'analysis';
    let llmResult;
    if (tryStructuredAnalysis) {
      try {
        llmResult = await generateWithRouter({
          system: systemInstruction,
          prompt: userPrompt,
          thinking: profile.thinking,
          maxOutputTokens: profile.maxOutputTokens,
          temperature: profile.temperature,
          responseMimeType: 'application/json',
          responseSchema: ANALYSIS_RESPONSE_SCHEMA,
          tier: 'main',
          allowExternal,
          compactPromptBuilder: buildCompactPrompt,
        });
      } catch (structuredErr) {
        // Fallback to plain text if schema rejected with 400
        if (structuredErr instanceof LlmClientFatalError && structuredErr.status === 400) {
          llmResult = await generateWithRouter({
            system: systemInstruction,
            prompt: userPrompt,
            thinking: profile.thinking,
            maxOutputTokens: profile.maxOutputTokens,
            temperature: profile.temperature,
            tier: 'main',
            allowExternal,
            compactPromptBuilder: buildCompactPrompt,
          });
        } else {
          throw structuredErr;
        }
      }
    } else {
      llmResult = await generateWithRouter({
        system: systemInstruction,
        prompt: userPrompt,
        thinking: profile.thinking,
        maxOutputTokens: profile.maxOutputTokens,
        temperature: profile.temperature,
        tier: 'main',
        allowExternal,
        compactPromptBuilder: buildCompactPrompt,
      });
    }

    let rawText = llmResult.text.trim();
    let structuredUsed = false;
    if (tryStructuredAnalysis && llmResult.meta.providerType !== 'openai-compatible') {
      const formatted = formatStructuredAnalysisToMarkdown(rawText);
      if (formatted) {
        rawText = formatted;
        structuredUsed = true;
      } else if (rawText.startsWith('{')) {
        // Partial/broken JSON from schema mode -> fallback cleanly to plain text
        const fallbackPlain = await generateWithRouter({
          system: systemInstruction,
          prompt: userPrompt,
          thinking: profile.thinking,
          maxOutputTokens: profile.maxOutputTokens,
          temperature: profile.temperature,
          tier: 'main',
          allowExternal,
          compactPromptBuilder: buildCompactPrompt,
        });
        if (fallbackPlain.text.trim()) {
          llmResult = fallbackPlain;
          rawText = fallbackPlain.text.trim();
        }
      }
    }

    if (!rawText) {
      res.status(502).json({
        error: 'Модель вернула пустой ответ. Попробуйте уточнить запрос.',
      });
      return;
    }

    console.log(
      `[LLM usage] route=/api/analyze user=${accessCheck.email} mode=${mode} structured=${structuredUsed} provider=${llmResult.meta.provider} model=${llmResult.meta.model} input=${llmResult.usage.promptTokens} cached=${llmResult.usage.cachedTokens} output=${llmResult.usage.candidatesTokens} total=${llmResult.usage.totalTokens}`,
    );

    const styleAudit = auditAiCliches(rawText);
    const verifiedCitations = verifyCitationsAgainstPromptContext(
      rawText,
      contextResult.selectedArticles,
    );

    void writeAuditLogEntry(effectiveChamberId, {
      uid: accessCheck.uid,
      userEmail: accessCheck.email,
      mode,
      provider: llmResult.meta.provider,
      providerType: llmResult.meta.providerType,
      model: llmResult.meta.model,
      fallbackUsed: llmResult.meta.fallbackUsed,
      externalUsed: llmResult.meta.externalUsed,
      promptTokens: llmResult.usage.promptTokens,
      cachedTokens: llmResult.usage.cachedTokens,
      candidatesTokens: llmResult.usage.candidatesTokens,
      totalTokens: llmResult.usage.totalTokens,
    });

    await recordUsageSuccess({
      userEmail: accessCheck.email,
      mode,
      model: llmResult.meta.model,
      provider: llmResult.meta.provider,
      promptTokens: llmResult.usage.promptTokens,
      cachedTokens: llmResult.usage.cachedTokens,
      candidatesTokens: llmResult.usage.candidatesTokens,
      totalTokens: llmResult.usage.totalTokens,
      hadRateLimit429: Boolean(llmResult.meta.hadRateLimit429),
    });

    res.json({
      text: rawText,
      structuredUsed,
      styleAudit,
      verifiedCitations,
      usage: llmResult.usage,
      meta: {
        provider: llmResult.meta.provider,
        providerType: llmResult.meta.providerType,
        model: llmResult.meta.model,
        fallbackUsed: llmResult.meta.fallbackUsed,
        externalUsed: llmResult.meta.externalUsed,
        warning: isOwner ? llmResult.meta.warning : undefined,
      },
      contextMeta: {
        usedFullCorpus: contextResult.usedFullCorpus,
        includedActTitles: contextResult.includedActTitles,
        matchedRefs: contextResult.matchedRefs,
        warnings: contextResult.warnings,
        totalCorpusChars: contextResult.totalCorpusChars,
      },
    });
  } catch (err) {
    if (err instanceof LlmExhaustedError && err.status === 429) {
      void recordQuotaHit429();
    }
    if (err instanceof LlmClientFatalError || err instanceof LlmExhaustedError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    console.error('Analyze endpoint error:', message);
    res.status(500).json({
      error: `Ошибка при обращении к аналитику: ${message}`,
    });
  }
});


/**
 * Heavy mode: three isolated legal perspectives.
 * The defense prompt is deliberately constructed without the prosecutor output.
 */
app.post('/api/heavy-mode', async (req, res) => {
  try {
    const accessCheck = await verifyAnalyzeAccess(req.headers.authorization);
    if (!accessCheck.ok) {
      res.status(accessCheck.status).json({ error: accessCheck.error });
      return;
    }

    const {
      chamberId: requestedChamberId = '',
      query = '',
      isDocumentImport = false,
      extraNotes = '',
      externalDraft = '',
      includeArchived = false,
      charter = null,
    } = req.body as {
      chamberId?: string;
      query?: string;
      isDocumentImport?: boolean;
      extraNotes?: string;
      externalDraft?: string;
      includeArchived?: boolean;
      charter?: Partial<CharterConfig> | null;
    };

    const queryLimit = isDocumentImport === true ? MAX_IMPORTED_DOCUMENT_CHARS : MAX_QUERY_CHARS;
    if (typeof query !== 'string' || query.trim().length < 5 || query.length > queryLimit) {
      res.status(400).json({ error: `Фабула должна содержать от 5 до ${queryLimit.toLocaleString('ru-RU')} символов.` });
      return;
    }
    if (typeof extraNotes !== 'string' || extraNotes.length > MAX_EXTRA_NOTES_CHARS) {
      res.status(400).json({ error: 'Уточнения не должны превышать 30 000 символов.' });
      return;
    }
    if (typeof externalDraft !== 'string' || externalDraft.length > 30_000) {
      res.status(400).json({ error: 'Внешний проект не должен превышать 30 000 символов.' });
      return;
    }

    const effectiveChamberId =
      accessCheck.chamberId ||
      (accessCheck.isPrimaryOwner && typeof requestedChamberId === 'string' ? requestedChamberId : '');
    if (!effectiveChamberId) {
      res.status(400).json({ error: 'Не определена рабочая палата для загрузки базы НПА.' });
      return;
    }

    const isOwner = accessCheck.isPrimaryOwner || accessCheck.isFullOwner;
    const budgetGate = await checkGlobalDailyBudgetGate(isOwner);
    if (!budgetGate.allowed) {
      res.status(429).json({ error: budgetGate.error });
      return;
    }
    const limitPreview = checkUserDailyLimit(accessCheck.uid, { isOwner });
    if (!limitPreview.allowed) {
      res.status(429).json({ error: `Достигнут суточный лимит запросов (${limitPreview.limit} в сутки).` });
      return;
    }

    const chamberActs = await getChamberActsCached(effectiveChamberId, accessCheck.idToken);
    const allowExternal = await fetchChamberAllowExternalAi(accessCheck.idToken, effectiveChamberId);
    const contextResult = buildLegalContext(
      chamberActs,
      `${query}\n${extraNotes}`,
      { maxContextChars: getRetrievalMaxChars(), includeArchived: Boolean(includeArchived) },
    );
    const normalizedCharter =
      charter && typeof charter.content === 'string' &&
      (charter.mode === 'custom_replace' || charter.mode === 'custom_append')
        ? {
            mode: charter.mode,
            title: String(charter.title || 'Пользовательский регламент').slice(0, 160),
            content: charter.content.slice(0, 80_000),
          }
        : null;

    const commonCase = [
      'ФАБУЛА ДЕЛА:',
      query,
      extraNotes ? `ДОПОЛНИТЕЛЬНЫЕ СВЕДЕНИЯ:\n${extraNotes}` : '',
      'ЕДИНЫЙ КОНТЕКСТ НОРМАТИВНЫХ АКТОВ (используй только применимые нормы; не выдумывай статьи):',
      contextResult.contextText,
    ].filter(Boolean).join('\n\n');
    const baseSystem = buildSystemInstruction('analysis', '', normalizedCharter);
    const stages = [
      {
        name: 'Прокурор',
        system: `${baseSystem}\n\nРОЛЬ: ПРОКУРОР. Независимо оцени материалы с позиции обвинения/заявителя. Выдели доказанные обстоятельства, элементы правонарушения, допустимость доказательств, применимые нормы, слабые места и то, что ещё требуется доказать. Не утверждай недоказанное как факт. Не имитируй позицию защиты.`,
        prompt: `${commonCase}\n\nПодготовь самостоятельную мотивированную позицию прокурора.`,
      },
      {
        name: 'Защита',
        system: `${baseSystem}\n\nРОЛЬ: ЗАЩИТА. Ты независимый защитник. Ищи оправдывающие и смягчающие обстоятельства, противоречия, пробелы, нарушения процедуры, вопросы допустимости и достаточности доказательств. Не соглашайся автоматически с обвинением. Не выдумывай факты и нормы.`,
        // Intentionally excludes the prosecutor stage output.
        prompt: `${commonCase}\n\nПодготовь самостоятельную позицию защиты. Тебе не передаётся и не должна быть известна позиция прокурора.`,
      },
      {
        name: 'Судья',
        system: `${baseSystem}\n\nРОЛЬ: НЕЗАВИСИМЫЙ СУДЬЯ. Не поддерживай автоматически ни одну сторону. Сопоставь доводы с материалами и нормативным контекстом, укажи какие обстоятельства установлены, какие не доказаны, оцени процессуальные вопросы и сформулируй мотивированный вывод. Если данных недостаточно, прямо укажи это.`,
        prompt: [
          commonCase,
          'ПОЗИЦИЯ ПРОКУРОРА:', '__PROSECUTOR__',
          'ПОЗИЦИЯ ЗАЩИТЫ:', '__DEFENSE__',
          externalDraft ? `ДОПОЛНИТЕЛЬНЫЙ ПРОЕКТ/МАТЕРИАЛ ДРУГОЙ МОДЕЛИ (проверь критически, не считай достоверным):\n${externalDraft}` : '',
          'Подготовь итоговую независимую судебную оценку с мотивировкой и выводом.',
        ].filter(Boolean).join('\n\n'),
      },
    ];

    consumeUserDailyRequest(accessCheck.uid, { isOwner });
    const profile = { thinking: 'HIGH' as const, maxOutputTokens: 6500, temperature: 0.2 };
    const runStage = async (stage: { name: string; system: string; prompt: string }) =>
      generateWithRouter({
        system: stage.system,
        prompt: stage.prompt,
        thinking: profile.thinking,
        maxOutputTokens: profile.maxOutputTokens,
        temperature: profile.temperature,
        tier: 'main',
        allowExternal,
      });

    const prosecutor = await runStage(stages[0]);
    const defense = await runStage(stages[1]);
    const judge = await runStage({
      ...stages[2],
      prompt: stages[2].prompt
        .replace('__PROSECUTOR__', prosecutor.text)
        .replace('__DEFENSE__', defense.text),
    });

    const results = [
      { name: 'Прокурор', result: prosecutor },
      { name: 'Защита', result: defense },
      { name: 'Судья', result: judge },
    ];
    for (const stage of results) {
      void writeAuditLogEntry(effectiveChamberId, {
        uid: accessCheck.uid,
        userEmail: accessCheck.email,
        mode: `heavy-mode: ${stage.name}`,
        provider: stage.result.meta.provider,
        providerType: stage.result.meta.providerType,
        model: stage.result.meta.model,
        fallbackUsed: stage.result.meta.fallbackUsed,
        externalUsed: stage.result.meta.externalUsed,
        promptTokens: stage.result.usage.promptTokens,
        cachedTokens: stage.result.usage.cachedTokens,
        candidatesTokens: stage.result.usage.candidatesTokens,
        totalTokens: stage.result.usage.totalTokens,
      });
      await recordUsageSuccess({
        userEmail: accessCheck.email,
        mode: 'analysis',
        model: stage.result.meta.model,
        provider: stage.result.meta.provider,
        promptTokens: stage.result.usage.promptTokens,
        cachedTokens: stage.result.usage.cachedTokens,
        candidatesTokens: stage.result.usage.candidatesTokens,
        totalTokens: stage.result.usage.totalTokens,
        hadRateLimit429: Boolean(stage.result.meta.hadRateLimit429),
      });
    }

    const text = [
      '# Позиция прокурора\n\n' + prosecutor.text,
      '# Позиция защиты\n\n' + defense.text,
      '# Итоговая оценка судьи\n\n' + judge.text,
    ].join('\n\n---\n\n');
    res.json({
      text,
      styleAudit: auditAiCliches(text),
      verifiedCitations: verifyCitationsAgainstPromptContext(text, contextResult.selectedArticles),
      usage: results.reduce((sum, stage) => ({
        promptTokens: sum.promptTokens + stage.result.usage.promptTokens,
        candidatesTokens: sum.candidatesTokens + stage.result.usage.candidatesTokens,
        cachedTokens: sum.cachedTokens + stage.result.usage.cachedTokens,
        totalTokens: sum.totalTokens + stage.result.usage.totalTokens,
      }), { promptTokens: 0, candidatesTokens: 0, cachedTokens: 0, totalTokens: 0 }),
      meta: {
        provider: judge.meta.provider,
        providerType: judge.meta.providerType,
        model: judge.meta.model,
        fallbackUsed: results.some((stage) => stage.result.meta.fallbackUsed),
        externalUsed: results.some((stage) => stage.result.meta.externalUsed),
        warning: isOwner ? results.map((stage) => stage.result.meta.warning).filter(Boolean).join(' ') : undefined,
      },
      contextMeta: {
        usedFullCorpus: contextResult.usedFullCorpus,
        includedActTitles: contextResult.includedActTitles,
        matchedRefs: contextResult.matchedRefs,
        warnings: contextResult.warnings,
        totalCorpusChars: contextResult.totalCorpusChars,
      },
    });
  } catch (err) {
    if (err instanceof LlmExhaustedError && err.status === 429) void recordQuotaHit429();
    if (err instanceof LlmClientFatalError || err instanceof LlmExhaustedError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    console.error('Heavy mode endpoint error:', message);
    res.status(500).json({ error: `Ошибка тяжёлого режима: ${message}` });
  }
});

function writeSseEvent(
  res: express.Response,
  event: string,
  payload: unknown,
): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
}

function createResponseAbortController(res: express.Response): AbortController {
  const controller = new AbortController();
  const abortOnDisconnect = () => {
    if (!res.writableFinished) controller.abort();
  };
  res.on('close', abortOnDisconnect);
  if (res.destroyed && !res.writableFinished) controller.abort();
  return controller;
}

function initSseResponse(
  res: express.Response,
  controller: AbortController = createResponseAbortController(res),
): AbortController {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  return controller;
}

function flattenActsToSegments(acts: LawAct[], includeArchived = false): PassedArticleSegment[] {
  const segments: PassedArticleSegment[] = [];
  for (const act of acts) {
    if (!includeArchived && act.editionStatus === 'archived') continue;
    for (const art of act.articles) {
      segments.push({
        actId: act.id,
        actTitle: act.title,
        shortCode: act.shortCode,
        hierarchyLevel: act.hierarchyLevel,
        articleNumber: art.articleNumber,
        heading: art.heading,
        content: art.content,
      });
    }
  }
  return segments;
}

function extractFollowupSpecificExcerpts(question: string, acts: LawAct[]): string {
  const mentionedNumbers = new Set<string>();
  const artRegex = /(?:ст\.?|статья|статье|статью|статьи|article)\s*([0-9]+(?:\.[0-9]+)*)/gi;
  let m: RegExpExecArray | null;
  while ((m = artRegex.exec(question)) !== null) {
    mentionedNumbers.add(m[1]);
  }
  if (mentionedNumbers.size === 0) return '';

  const snippets: string[] = [];
  let usedChars = 0;
  for (const act of acts) {
    if (act.editionStatus === 'archived') continue;
    for (const art of act.articles) {
      const normalizedArt = art.articleNumber.replace(/[^\d.]/g, '');
      if (mentionedNumbers.has(normalizedArt)) {
        const block = `[${act.shortCode || act.title} · Ст. ${art.articleNumber}${art.heading ? ` — ${art.heading}` : ''}]\n${art.content}`;
        if (usedChars + block.length > 8000) break;
        snippets.push(block);
        usedChars += block.length;
      }
    }
    if (snippets.length >= 4) break;
  }
  return snippets.join('\n\n');
}

app.post('/api/analyze-stream', async (req, res) => {
  try {
    const accessCheck = await verifyAnalyzeAccess(req.headers.authorization);
    if (!accessCheck.ok) {
      res.status(accessCheck.status).json({ error: accessCheck.error });
      return;
    }

    const {
      chamberId: requestedChamberId = '',
      mode = 'analysis',
      documentType = '',
      query = '',
      isDocumentImport = false,
      extraNotes = '',
      includeArchived = false,
      charter = null,
    } = req.body as {
      chamberId?: string;
      mode?: AnalysisMode;
      documentType?: string;
      query?: string;
      isDocumentImport?: boolean;
      extraNotes?: string;
      includeArchived?: boolean;
      charter?: Partial<CharterConfig> | null;
    };

    if (!query || typeof query !== 'string' || query.trim().length < 5) {
      res.status(400).json({
        error: 'Опишите правовую ситуацию, вопрос или текст для проверки (минимум 5 символов).',
      });
      return;
    }
    const queryLimit = isDocumentImport === true ? MAX_IMPORTED_DOCUMENT_CHARS : MAX_QUERY_CHARS;
    if (query.length > queryLimit) {
      res.status(400).json({
        error: `Основной запрос превышает лимит ${queryLimit.toLocaleString('ru-RU')} символов.`,
      });
      return;
    }
    if (typeof extraNotes === 'string' && extraNotes.length > MAX_EXTRA_NOTES_CHARS) {
      res.status(400).json({
        error: `Поле уточнений превышает лимит ${MAX_EXTRA_NOTES_CHARS.toLocaleString('ru-RU')} символов.`,
      });
      return;
    }

    const effectiveChamberId =
      accessCheck.chamberId ||
      (accessCheck.isPrimaryOwner && typeof requestedChamberId === 'string'
        ? requestedChamberId
        : '');
    if (!effectiveChamberId) {
      res.status(400).json({ error: 'Не определена рабочая палата для загрузки базы НПА.' });
      return;
    }

    const isOwner = accessCheck.isPrimaryOwner || accessCheck.isFullOwner;
    const budgetGate = await checkGlobalDailyBudgetGate(isOwner);
    if (!budgetGate.allowed) {
      res.status(429).json({ error: budgetGate.error });
      return;
    }

    const limitPreview = checkUserDailyLimit(accessCheck.uid, { isOwner });
    if (!limitPreview.allowed) {
      res.status(429).json({
        error: `Достигнут суточный лимит запросов (${limitPreview.limit} в сутки). Лимит обновится после 00:00 по Тихоокеанскому времени (America/Los_Angeles).`,
      });
      return;
    }

    const chamberActs = await getChamberActsCached(
      effectiveChamberId,
      accessCheck.idToken,
    );
    const allowExternal = await fetchChamberAllowExternalAi(
      accessCheck.idToken,
      effectiveChamberId,
    );

    const retrievalMaxChars = getRetrievalMaxChars();
    const safeExtraNotes = typeof extraNotes === 'string' ? extraNotes : '';
    const contextResult = buildLegalContext(
      chamberActs,
      `${query}\n${safeExtraNotes}`,
      {
        maxContextChars: retrievalMaxChars,
        includeArchived: Boolean(includeArchived),
      },
    );

    const normalizedCharter =
      charter &&
      typeof charter.content === 'string' &&
      (charter.mode === 'custom_replace' || charter.mode === 'custom_append')
        ? {
            mode: charter.mode,
            title: String(charter.title || 'Пользовательский регламент').slice(0, 160),
            content: charter.content.slice(0, 80_000),
          }
        : null;

    const systemInstruction = buildSystemInstruction(mode, documentType, normalizedCharter);
    const userPrompt = buildAnalyzeUserPrompt({
      legalContextText: contextResult.contextText,
      userQuery: query,
      extraNotes: safeExtraNotes,
    });
    const profile = resolveGenerationProfile(mode, query);
    consumeUserDailyRequest(accessCheck.uid, { isOwner });

    const abortController = initSseResponse(res);

    const buildCompactPrompt = (maxInputTokens: number) => {
      const totalCharBudget = Math.floor(maxInputTokens * 2.1);
      const fixedChars =
        systemInstruction.length + query.length + safeExtraNotes.length + 1200;
      const availableContextChars = totalCharBudget - fixedChars;
      if (availableContextChars < 4000) return null;
      const compactContext = buildLegalContext(
        chamberActs,
        `${query}\n${safeExtraNotes}`,
        {
          maxContextChars: Math.min(retrievalMaxChars, availableContextChars),
          includeArchived: Boolean(includeArchived),
        },
      );
      return {
        system: systemInstruction,
        prompt: buildAnalyzeUserPrompt({
          legalContextText: compactContext.contextText,
          userQuery: query,
          extraNotes: safeExtraNotes,
        }),
      };
    };

    try {
      const tryStructured = mode === 'analysis';
      let lastRendered = '';
      let activeProviderType = '';

      const emitProgressiveText = (fullRaw: string) => {
        if (tryStructured && activeProviderType !== 'openai-compatible' && fullRaw.trimStart().startsWith('{')) {
          const formatted = formatPartialStructuredAnalysisToMarkdown(fullRaw);
          if (formatted && formatted !== lastRendered) {
            lastRendered = formatted;
            writeSseEvent(res, 'delta', { text: formatted });
          }
        } else {
          lastRendered = fullRaw;
          writeSseEvent(res, 'delta', { text: fullRaw });
        }
      };

      let llmResult;
      try {
        llmResult = await generateStreamWithRouter(
          {
            system: systemInstruction,
            prompt: userPrompt,
            thinking: profile.thinking,
            maxOutputTokens: profile.maxOutputTokens,
            temperature: profile.temperature,
            responseMimeType: tryStructured ? 'application/json' : undefined,
            responseSchema: tryStructured ? ANALYSIS_RESPONSE_SCHEMA : undefined,
            tier: 'main',
            allowExternal,
            compactPromptBuilder: buildCompactPrompt,
            signal: abortController.signal,
          },
          {
            onStart: (info) => {
              activeProviderType = info.providerType;
              writeSseEvent(res, 'start', info);
            },
            onChunk: (fullText) => emitProgressiveText(fullText),
          },
        );
      } catch (err) {
        if (tryStructured && err instanceof LlmClientFatalError && err.status === 400) {
          lastRendered = '';
          llmResult = await generateStreamWithRouter(
            {
              system: systemInstruction,
              prompt: userPrompt,
              thinking: profile.thinking,
              maxOutputTokens: profile.maxOutputTokens,
              temperature: profile.temperature,
              tier: 'main',
              allowExternal,
              compactPromptBuilder: buildCompactPrompt,
              signal: abortController.signal,
            },
            {
              onStart: (info) => {
                activeProviderType = info.providerType;
                writeSseEvent(res, 'start', info);
              },
              onChunk: (fullText) => {
                lastRendered = fullText;
                writeSseEvent(res, 'delta', { text: fullText });
              },
            },
          );
        } else {
          throw err;
        }
      }

      let rawText = llmResult.text.trim();
      let structuredUsed = false;

      if (tryStructured && llmResult.meta.providerType !== 'openai-compatible') {
        const formatted = llmResult.aborted
          ? formatPartialStructuredAnalysisToMarkdown(rawText)
          : formatStructuredAnalysisToMarkdown(rawText);
        if (formatted) {
          rawText = formatted;
          structuredUsed = !llmResult.aborted;
        } else if (!llmResult.aborted && rawText.startsWith('{')) {
          const fallbackPlain = await generateWithRouter({
            system: systemInstruction,
            prompt: userPrompt,
            thinking: profile.thinking,
            maxOutputTokens: profile.maxOutputTokens,
            temperature: profile.temperature,
            tier: 'main',
            allowExternal,
            compactPromptBuilder: buildCompactPrompt,
          });
          if (fallbackPlain.text.trim()) {
            llmResult = fallbackPlain;
            rawText = fallbackPlain.text.trim();
          }
        }
      }

      if (!rawText && !llmResult.aborted) {
        writeSseEvent(res, 'error', {
          error: 'Модель вернула пустой ответ. Попробуйте уточнить запрос.',
          status: 502,
        });
        res.end();
        return;
      }

      const finalDisplayText = rawText || lastRendered;
      const styleAudit = finalDisplayText ? auditAiCliches(finalDisplayText) : null;
      const verifiedCitations = finalDisplayText
        ? verifyCitationsAgainstPromptContext(finalDisplayText, contextResult.selectedArticles)
        : [];

      console.log(
        `[LLM usage] route=/api/analyze-stream user=${accessCheck.email} mode=${mode} aborted=${Boolean(llmResult.aborted)} structured=${structuredUsed} provider=${llmResult.meta.provider} model=${llmResult.meta.model} input=${llmResult.usage.promptTokens} cached=${llmResult.usage.cachedTokens} output=${llmResult.usage.candidatesTokens} total=${llmResult.usage.totalTokens}`,
      );

      void writeAuditLogEntry(effectiveChamberId, {
        uid: accessCheck.uid,
        userEmail: accessCheck.email,
        mode: llmResult.aborted ? `${mode} (прервано)` : mode,
        provider: llmResult.meta.provider,
        providerType: llmResult.meta.providerType,
        model: llmResult.meta.model,
        fallbackUsed: llmResult.meta.fallbackUsed,
        externalUsed: llmResult.meta.externalUsed,
        promptTokens: llmResult.usage.promptTokens,
        cachedTokens: llmResult.usage.cachedTokens,
        candidatesTokens: llmResult.usage.candidatesTokens,
        totalTokens: llmResult.usage.totalTokens,
      });

      await recordUsageSuccess({
        userEmail: accessCheck.email,
        mode: llmResult.aborted ? `${mode} (прервано)` : mode,
        model: llmResult.meta.model,
        provider: llmResult.meta.provider,
        promptTokens: llmResult.usage.promptTokens,
        cachedTokens: llmResult.usage.cachedTokens,
        candidatesTokens: llmResult.usage.candidatesTokens,
        totalTokens: llmResult.usage.totalTokens,
        hadRateLimit429: Boolean(llmResult.meta.hadRateLimit429),
      });

      writeSseEvent(res, 'done', {
        text: finalDisplayText,
        aborted: Boolean(llmResult.aborted),
        structuredUsed,
        styleAudit,
        verifiedCitations,
        usage: llmResult.usage,
        meta: {
          provider: llmResult.meta.provider,
          providerType: llmResult.meta.providerType,
          model: llmResult.meta.model,
          fallbackUsed: llmResult.meta.fallbackUsed,
          externalUsed: llmResult.meta.externalUsed,
          warning: isOwner ? llmResult.meta.warning : undefined,
        },
        contextMeta: {
          usedFullCorpus: contextResult.usedFullCorpus,
          includedActTitles: contextResult.includedActTitles,
          matchedRefs: contextResult.matchedRefs,
          warnings: contextResult.warnings,
          totalCorpusChars: contextResult.totalCorpusChars,
        },
      });
      res.end();
    } catch (streamErr) {
      if (streamErr instanceof LlmExhaustedError && streamErr.status === 429) {
        void recordQuotaHit429();
      }
      const status =
        streamErr instanceof LlmClientFatalError || streamErr instanceof LlmExhaustedError
          ? streamErr.status
          : 500;
      const msg =
        streamErr instanceof Error ? streamErr.message : 'Ошибка потоковой генерации.';
      writeSseEvent(res, 'error', { error: msg, status });
      res.end();
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!res.headersSent) {
      res.status(500).json({ error: `Ошибка при обращении к аналитику: ${message}` });
    } else {
      writeSseEvent(res, 'error', { error: message, status: 500 });
      res.end();
    }
  }
});

app.post('/api/followup-stream', async (req, res) => {
  // Listen for disconnects before any authentication/cache awaits; otherwise an early Stop can be missed.
  const abortController = createResponseAbortController(res);
  try {
    const accessCheck = await verifyAnalyzeAccess(req.headers.authorization);
    if (!accessCheck.ok) {
      res.status(accessCheck.status).json({ error: accessCheck.error });
      return;
    }

    const {
      chamberId: requestedChamberId = '',
      caseSummary = '',
      history = [],
      question = '',
      includeArchived = false,
    } = req.body as {
      chamberId?: string;
      caseSummary?: string;
      history?: Array<{ role: 'user' | 'model'; text: string }>;
      question?: string;
      includeArchived?: boolean;
    };

    if (!question || typeof question !== 'string' || question.trim().length < 2) {
      res.status(400).json({ error: 'Введите уточняющий вопрос (минимум 2 символа).' });
      return;
    }
    if (question.length > 6000) {
      res.status(400).json({ error: 'Уточняющий вопрос слишком длинный (максимум 6 000 символов).' });
      return;
    }

    const effectiveChamberId =
      accessCheck.chamberId ||
      (accessCheck.isPrimaryOwner && typeof requestedChamberId === 'string'
        ? requestedChamberId
        : '');
    if (!effectiveChamberId) {
      res.status(400).json({ error: 'Не определена рабочая палата.' });
      return;
    }

    const isOwner = accessCheck.isPrimaryOwner || accessCheck.isFullOwner;
    const budgetGate = await checkGlobalDailyBudgetGate(isOwner);
    if (!budgetGate.allowed) {
      res.status(429).json({ error: budgetGate.error });
      return;
    }

    const limitPreview = checkUserDailyLimit(accessCheck.uid, { isOwner });
    if (!limitPreview.allowed) {
      res.status(429).json({
        error: `Достигнут суточный лимит запросов (${limitPreview.limit} в сутки).`,
      });
      return;
    }

    const safeHistory = Array.isArray(history)
      ? history
          .filter(
            (h) =>
              h &&
              (h.role === 'user' || h.role === 'model') &&
              typeof h.text === 'string' &&
              h.text.trim().length > 0,
          )
          .slice(-8)
      : [];

    const chamberActs = await getChamberActsCached(
      effectiveChamberId,
      accessCheck.idToken,
    );
    const allowExternal = await fetchChamberAllowExternalAi(
      accessCheck.idToken,
      effectiveChamberId,
    );

    const mentionedExcerpts = extractFollowupSpecificExcerpts(question, chamberActs);
    const systemInstruction = buildFollowupSystemInstruction();
    const userPrompt = buildFollowupUserPrompt({
      caseSummary: typeof caseSummary === 'string' ? caseSummary : '',
      history: safeHistory,
      question,
      matchedExcerptsText: mentionedExcerpts,
    });

    consumeUserDailyRequest(accessCheck.uid, { isOwner });
    initSseResponse(res, abortController);

    try {
      let lastText = '';
      const llmResult = await generateStreamWithRouter(
        {
          system: systemInstruction,
          prompt: userPrompt,
          thinking: 'LOW',
          maxOutputTokens: 2500,
          temperature: 0.3,
          tier: 'main',
          allowExternal,
          signal: abortController.signal,
        },
        {
          onStart: (info) => writeSseEvent(res, 'start', info),
          onChunk: (fullText) => {
            lastText = fullText;
            writeSseEvent(res, 'delta', { text: fullText });
          },
        },
      );

      const finalText = (llmResult.text || lastText).trim();
      const allSegments = flattenActsToSegments(chamberActs, Boolean(includeArchived));
      const verifiedCitations = finalText
        ? verifyCitationsAgainstPromptContext(finalText, allSegments)
        : [];

      console.log(
        `[LLM usage] route=/api/followup-stream user=${accessCheck.email} aborted=${Boolean(llmResult.aborted)} provider=${llmResult.meta.provider} model=${llmResult.meta.model} input=${llmResult.usage.promptTokens} cached=${llmResult.usage.cachedTokens} output=${llmResult.usage.candidatesTokens} total=${llmResult.usage.totalTokens}`,
      );

      void writeAuditLogEntry(effectiveChamberId, {
        uid: accessCheck.uid,
        userEmail: accessCheck.email,
        mode: llmResult.aborted ? 'followup (прервано)' : 'followup',
        provider: llmResult.meta.provider,
        providerType: llmResult.meta.providerType,
        model: llmResult.meta.model,
        fallbackUsed: llmResult.meta.fallbackUsed,
        externalUsed: llmResult.meta.externalUsed,
        promptTokens: llmResult.usage.promptTokens,
        cachedTokens: llmResult.usage.cachedTokens,
        candidatesTokens: llmResult.usage.candidatesTokens,
        totalTokens: llmResult.usage.totalTokens,
      });

      await recordUsageSuccess({
        userEmail: accessCheck.email,
        mode: llmResult.aborted ? 'followup (прервано)' : 'followup',
        model: llmResult.meta.model,
        provider: llmResult.meta.provider,
        promptTokens: llmResult.usage.promptTokens,
        cachedTokens: llmResult.usage.cachedTokens,
        candidatesTokens: llmResult.usage.candidatesTokens,
        totalTokens: llmResult.usage.totalTokens,
        hadRateLimit429: Boolean(llmResult.meta.hadRateLimit429),
      });

      writeSseEvent(res, 'done', {
        text: finalText,
        aborted: Boolean(llmResult.aborted),
        verifiedCitations,
        usage: llmResult.usage,
        meta: {
          provider: llmResult.meta.provider,
          providerType: llmResult.meta.providerType,
          model: llmResult.meta.model,
          fallbackUsed: llmResult.meta.fallbackUsed,
          externalUsed: llmResult.meta.externalUsed,
          warning: isOwner ? llmResult.meta.warning : undefined,
        },
      });
      res.end();
    } catch (streamErr) {
      if (streamErr instanceof LlmExhaustedError && streamErr.status === 429) {
        void recordQuotaHit429();
      }
      const status =
        streamErr instanceof LlmClientFatalError || streamErr instanceof LlmExhaustedError
          ? streamErr.status
          : 500;
      const msg =
        streamErr instanceof Error ? streamErr.message : 'Ошибка уточняющего ответа.';
      writeSseEvent(res, 'error', { error: msg, status });
      res.end();
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!res.headersSent) {
      res.status(500).json({ error: `Ошибка уточнения: ${message}` });
    } else {
      writeSseEvent(res, 'error', { error: message, status: 500 });
      res.end();
    }
  }
});

app.get('/api/audit-logs', async (req, res) => {
  const accessCheck = await verifyOwnerAccess(req.headers.authorization);
  if (!accessCheck.ok) {
    res.status(accessCheck.status).json({ error: accessCheck.error });
    return;
  }

  const requestedChamberId =
    typeof req.query.chamberId === 'string' ? req.query.chamberId : '';
  const effectiveChamberId =
    accessCheck.chamberId ||
    (accessCheck.isPrimaryOwner ? requestedChamberId : '');

  if (!effectiveChamberId) {
    res.status(400).json({ error: 'Не определена рабочая палата для журнала.' });
    return;
  }

  const limitNum = Number(req.query.limit || 50);
  const data = await readAuditLogsForChamber(effectiveChamberId, limitNum);
  res.json(data);
});

app.post('/api/humanize', async (req, res) => {
  try {
    const accessCheck = await verifyAnalyzeAccess(req.headers.authorization);
    if (!accessCheck.ok) {
      res.status(accessCheck.status).json({ error: accessCheck.error });
      return;
    }

    const { text = '', chamberId: requestedChamberId = '' } = req.body as {
      text?: string;
      chamberId?: string;
    };
    if (!text || typeof text !== 'string' || text.trim().length < 20) {
      res.status(400).json({ error: 'Передайте текст документа для редактуры стиля.' });
      return;
    }

    if (text.length > 120_000) {
      res.status(400).json({ error: 'Текст документа превышает допустимый размер.' });
      return;
    }

    // Free regex scan first — avoid calling any LLM if text is already clean
    const scan = findProblematicParagraphs(text);
    if (scan.clean) {
      res.json({
        text: text.trim(),
        styleAudit: scan.audit,
        alreadyClean: true,
        message: 'Текст чистый',
        usage: {
          promptTokens: 0,
          candidatesTokens: 0,
          cachedTokens: 0,
          totalTokens: 0,
        },
        meta: null,
      });
      return;
    }

    const isOwner = accessCheck.isPrimaryOwner || accessCheck.isFullOwner;
    const budgetGate = await checkGlobalDailyBudgetGate(isOwner);
    if (!budgetGate.allowed) {
      res.status(429).json({ error: budgetGate.error });
      return;
    }

    const limitPreview = checkUserDailyLimit(accessCheck.uid, { isOwner });
    if (!limitPreview.allowed) {
      res.status(429).json({
        error: `Достигнут суточный лимит запросов (${limitPreview.limit} в сутки).`,
      });
      return;
    }

    const effectiveChamberId =
      accessCheck.chamberId ||
      (accessCheck.isPrimaryOwner && typeof requestedChamberId === 'string'
        ? requestedChamberId
        : '');

    const allowExternal = await fetchChamberAllowExternalAi(
      accessCheck.idToken,
      effectiveChamberId,
    );

    const blocksPayload = scan.problematicIndices
      .map(
        (idx) =>
          `<<<P_${idx}>>>\n${scan.paragraphs[idx]}\n<<<END_P_${idx}>>>`,
      )
      .join('\n\n');

    consumeUserDailyRequest(accessCheck.uid, { isOwner });

    const llmResult = await generateWithRouter({
      prompt: `Отредактируй ТОЛЬКО приведённые проблемные абзацы юридического документа, не меняя НИ ОДНОЙ ссылки на статьи, номера НПА, даты, факты, пометки [ПРОВЕРИТЬ ПО ИГРОВОМУ ЗАКОНОДАТЕЛЬСТВУ] и выводы.
Убери нейросетевые клише («стоит отметить», «важно подчеркнуть», «несомненно», «безусловно», «подводя итог»), избыточные длинные тире и пафосные эпитеты, сохранив сухой деловой язык юриста.
Верни каждый абзац строго внутри тех же маркеров <<<P_N>>> ... <<<END_P_N>>> без лишних пояснений.

${blocksPayload}`,
      thinking: 'LOW',
      maxOutputTokens: 2500,
      tier: 'check',
      allowExternal,
    });

    const parsedBlocks = extractRewrittenParagraphBlocks(
      llmResult.text,
      scan.problematicIndices,
    );

    let cleaned = '';
    if (parsedBlocks) {
      cleaned = reassembleParagraphs(scan.paragraphs, parsedBlocks).trim();
    } else if (scan.problematicIndices.length === 1 && llmResult.text.trim()) {
      const fallbackMap = new Map<number, string>([
        [scan.problematicIndices[0], llmResult.text.trim()],
      ]);
      cleaned = reassembleParagraphs(scan.paragraphs, fallbackMap).trim();
    } else {
      cleaned = text.trim();
    }

    console.log(
      `[LLM usage] route=/api/humanize user=${accessCheck.email} edited=${scan.problematicIndices.length}/${scan.paragraphs.length} provider=${llmResult.meta.provider} model=${llmResult.meta.model} input=${llmResult.usage.promptTokens} cached=${llmResult.usage.cachedTokens} output=${llmResult.usage.candidatesTokens} total=${llmResult.usage.totalTokens}`,
    );

    if (effectiveChamberId) {
      void writeAuditLogEntry(effectiveChamberId, {
        uid: accessCheck.uid,
        userEmail: accessCheck.email,
        mode: 'humanize',
        provider: llmResult.meta.provider,
        providerType: llmResult.meta.providerType,
        model: llmResult.meta.model,
        fallbackUsed: llmResult.meta.fallbackUsed,
        externalUsed: llmResult.meta.externalUsed,
        promptTokens: llmResult.usage.promptTokens,
        cachedTokens: llmResult.usage.cachedTokens,
        candidatesTokens: llmResult.usage.candidatesTokens,
        totalTokens: llmResult.usage.totalTokens,
      });
    }

    await recordUsageSuccess({
      userEmail: accessCheck.email,
      mode: 'humanize',
      model: llmResult.meta.model,
      provider: llmResult.meta.provider,
      promptTokens: llmResult.usage.promptTokens,
      cachedTokens: llmResult.usage.cachedTokens,
      candidatesTokens: llmResult.usage.candidatesTokens,
      totalTokens: llmResult.usage.totalTokens,
      hadRateLimit429: Boolean(llmResult.meta.hadRateLimit429),
    });

    res.json({
      text: cleaned,
      styleAudit: auditAiCliches(cleaned),
      alreadyClean: false,
      editedParagraphs: scan.problematicIndices.length,
      totalParagraphs: scan.paragraphs.length,
      usage: llmResult.usage,
      meta: {
        provider: llmResult.meta.provider,
        providerType: llmResult.meta.providerType,
        model: llmResult.meta.model,
        fallbackUsed: llmResult.meta.fallbackUsed,
        externalUsed: llmResult.meta.externalUsed,
        warning: isOwner ? llmResult.meta.warning : undefined,
      },
    });
  } catch (err) {
    if (err instanceof LlmExhaustedError && err.status === 429) {
      void recordQuotaHit429();
    }
    if (err instanceof LlmClientFatalError || err instanceof LlmExhaustedError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: `Ошибка редактуры стиля: ${message}` });
  }
});

app.post('/api/verify-citations', async (req, res) => {
  try {
    const accessCheck = await verifyAnalyzeAccess(req.headers.authorization);
    if (!accessCheck.ok) {
      res.status(accessCheck.status).json({ error: accessCheck.error });
      return;
    }

    const {
      chamberId: requestedChamberId = '',
      answerText = '',
      writerProvider = '',
      isAutoStrict = false,
    } = req.body as {
      chamberId?: string;
      answerText?: string;
      writerProvider?: string;
      isAutoStrict?: boolean;
    };

    if (!answerText || typeof answerText !== 'string' || answerText.trim().length < 20) {
      res.status(400).json({ error: 'Передайте текст ответа для перепроверки ссылок.' });
      return;
    }

    if (answerText.length > 100_000) {
      res.status(400).json({ error: 'Текст ответа превышает допустимый размер.' });
      return;
    }

    const effectiveChamberId =
      accessCheck.chamberId ||
      (accessCheck.isPrimaryOwner && typeof requestedChamberId === 'string'
        ? requestedChamberId
        : '');

    if (!effectiveChamberId) {
      res.status(400).json({ error: 'Не определена рабочая палата для сверки статей.' });
      return;
    }

    const isOwner = accessCheck.isPrimaryOwner || accessCheck.isFullOwner;
    if (!isAutoStrict) {
      const budgetGate = await checkGlobalDailyBudgetGate(isOwner);
      if (!budgetGate.allowed) {
        res.status(429).json({ error: budgetGate.error });
        return;
      }

      const limitPreview = checkUserDailyLimit(accessCheck.uid, { isOwner });
      if (!limitPreview.allowed) {
        res.status(429).json({
          error: `Достигнут суточный лимит запросов (${limitPreview.limit} в сутки).`,
        });
        return;
      }
    }

    const chamberActs = await getChamberActsCached(
      effectiveChamberId,
      accessCheck.idToken,
    );

    const allSegments: PassedArticleSegment[] = [];
    for (const act of chamberActs) {
      if (act.editionStatus === 'archived') continue;
      for (const art of act.articles) {
        allSegments.push({
          actId: act.id,
          actTitle: act.title,
          shortCode: act.shortCode,
          hierarchyLevel: act.hierarchyLevel,
          articleNumber: art.articleNumber,
          heading: art.heading,
          content: art.content,
        });
      }
    }

    const citedRefs = verifyCitationsAgainstPromptContext(answerText, allSegments);
    const foundWithText = citedRefs.filter((c) => c.found && c.matchedContent);

    if (foundWithText.length === 0) {
      res.json({
        items: [],
        meta: null,
        usage: {
          promptTokens: 0,
          candidatesTokens: 0,
          cachedTokens: 0,
          totalTokens: 0,
        },
        message: 'В ответе не найдены статьи из активной базы для содержательной перепроверки.',
      });
      return;
    }

    const allowExternal = await fetchChamberAllowExternalAi(
      accessCheck.idToken,
      effectiveChamberId,
    );

    if (!isAutoStrict) {
      consumeUserDailyRequest(accessCheck.uid, { isOwner });
    }

    const verifyPrompt = buildCitationVerificationPrompt(answerText, foundWithText);
    let llmResult;
    try {
      llmResult = await generateWithRouter({
        prompt: verifyPrompt,
        thinking: 'LOW',
        maxOutputTokens: 1800,
        temperature: 0.1,
        responseMimeType: 'application/json',
        responseSchema: CITATION_CHECK_RESPONSE_SCHEMA,
        tier: 'check',
        allowExternal,
        preferDifferentFromProvider: writerProvider || undefined,
      });
    } catch (err) {
      if (err instanceof LlmClientFatalError && err.status === 400) {
        llmResult = await generateWithRouter({
          prompt: verifyPrompt,
          thinking: 'LOW',
          maxOutputTokens: 1800,
          temperature: 0.1,
          tier: 'check',
          allowExternal,
          preferDifferentFromProvider: writerProvider || undefined,
        });
      } else {
        throw err;
      }
    }

    const items = parseAiVerificationJson(llmResult.text);
    console.log(
      `[LLM usage] route=/api/verify-citations user=${accessCheck.email} checked=${foundWithText.length} items=${items.length} provider=${llmResult.meta.provider} model=${llmResult.meta.model} input=${llmResult.usage.promptTokens} output=${llmResult.usage.candidatesTokens}`,
    );

    void writeAuditLogEntry(effectiveChamberId, {
      uid: accessCheck.uid,
      userEmail: accessCheck.email,
      mode: isAutoStrict ? 'verify (авто)' : 'verify',
      provider: llmResult.meta.provider,
      providerType: llmResult.meta.providerType,
      model: llmResult.meta.model,
      fallbackUsed: llmResult.meta.fallbackUsed,
      externalUsed: llmResult.meta.externalUsed,
      promptTokens: llmResult.usage.promptTokens,
      cachedTokens: llmResult.usage.cachedTokens,
      candidatesTokens: llmResult.usage.candidatesTokens,
      totalTokens: llmResult.usage.totalTokens,
    });

    await recordUsageSuccess({
      userEmail: accessCheck.email,
      mode: isAutoStrict ? 'verify (авто)' : 'verify',
      model: llmResult.meta.model,
      provider: llmResult.meta.provider,
      promptTokens: llmResult.usage.promptTokens,
      cachedTokens: llmResult.usage.cachedTokens,
      candidatesTokens: llmResult.usage.candidatesTokens,
      totalTokens: llmResult.usage.totalTokens,
      hadRateLimit429: Boolean(llmResult.meta.hadRateLimit429),
    });

    res.json({
      items,
      usage: llmResult.usage,
      meta: {
        provider: llmResult.meta.provider,
        providerType: llmResult.meta.providerType,
        model: llmResult.meta.model,
        fallbackUsed: llmResult.meta.fallbackUsed,
        externalUsed: llmResult.meta.externalUsed,
        warning: isOwner ? llmResult.meta.warning : undefined,
      },
      message:
        items.length === 0
          ? 'Модель проверки не выделила спорных утверждений для списка.'
          : undefined,
    });
  } catch (err) {
    if (err instanceof LlmExhaustedError && err.status === 429) {
      void recordQuotaHit429();
    }
    if (err instanceof LlmClientFatalError || err instanceof LlmExhaustedError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: `Ошибка перепроверки норм: ${message}` });
  }
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://localhost:${PORT}`);
  });
}

startServer();
