import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { createServer as createViteServer } from 'vite';
import { buildLegalContext } from './src/utils/legalRetriever';
import { parseLegislationText } from './src/utils/legalParser';
import { auditAiCliches } from './src/utils/antiAiStyle';
import { buildAnalyzeUserPrompt, buildSystemInstruction } from './server/legalPrompt';
import {
  fetchChamberAllowExternalAi,
  verifyAnalyzeAccess,
  verifyOwnerAccess,
} from './server/authGuard';
import {
  generateWithRouter,
  getPublicLlmOverview,
  LlmClientFatalError,
  LlmExhaustedError,
  loadLlmConfig,
  testExternalSlotConnection,
  type ThinkingPreference,
} from './server/llm';
import type {
  AnalysisMode,
  CharterConfig,
  EditionStatus,
  HierarchyLevel,
  LawAct,
} from './src/types/legal';

const app = express();
app.use(express.json({ limit: '15mb' }));

const PORT = Number(process.env.PORT) || 3000;

interface IncomingActPayload {
  id: string;
  chamberId?: string;
  title: string;
  shortCode: string;
  hierarchyLevel: HierarchyLevel;
  editionDate: string;
  editionStatus: EditionStatus;
  fullText: string;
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
      extraNotes = '',
      includeArchived = false,
      acts = [],
      charter = null,
    } = req.body as {
      chamberId?: string;
      mode?: AnalysisMode;
      documentType?: string;
      query?: string;
      extraNotes?: string;
      includeArchived?: boolean;
      acts?: IncomingActPayload[];
      charter?: Partial<CharterConfig> | null;
    };

    if (!query || typeof query !== 'string' || query.trim().length < 5) {
      res.status(400).json({
        error: 'Опишите правовую ситуацию, вопрос или текст для проверки (минимум 5 символов).',
      });
      return;
    }

    const normalizedActs: LawAct[] = (Array.isArray(acts) ? acts : []).map((a) => {
      const fullText = typeof a.fullText === 'string' ? a.fullText : '';
      const articles = parseLegislationText(fullText);
      return {
        id: String(a.id || 'act'),
        chamberId: String(a.chamberId || 'local'),
        title: String(a.title || 'Без названия'),
        shortCode: String(a.shortCode || 'НПА'),
        hierarchyLevel: ([1, 2, 3, 4, 5, 6, 7, 8].includes(Number(a.hierarchyLevel))
          ? Number(a.hierarchyLevel)
          : 3) as HierarchyLevel,
        editionDate: String(a.editionDate || 'Не указана'),
        editionStatus: (['active', 'archived', 'unverified'].includes(a.editionStatus)
          ? a.editionStatus
          : 'unverified') as EditionStatus,
        articleCount: articles.length,
        charCount: fullText.length,
        chunkCount: 1,
        fullText,
        articles,
        authorId: 'server',
        createdAtMs: 0,
        updatedAtMs: 0,
      };
    });

    const effectiveChamberId =
      accessCheck.chamberId ||
      (accessCheck.isPrimaryOwner && typeof requestedChamberId === 'string'
        ? requestedChamberId
        : '') ||
      (accessCheck.isPrimaryOwner && normalizedActs[0]?.chamberId
        ? normalizedActs[0].chamberId
        : '');

    const allowExternal = await fetchChamberAllowExternalAi(
      accessCheck.idToken,
      effectiveChamberId,
    );

    const contextResult = buildLegalContext(normalizedActs, `${query}\n${extraNotes}`, {
      maxContextChars: 170_000,
      includeArchived: Boolean(includeArchived),
    });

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
      extraNotes,
    });

    const isComplexCase =
      mode === 'document' ||
      query.trim().length >= 1200 ||
      (normalizedActs.length >= 6 && query.trim().length >= 600);
    const thinking: ThinkingPreference = isComplexCase ? 'HIGH' : 'MEDIUM';

    const llmResult = await generateWithRouter({
      system: systemInstruction,
      prompt: userPrompt,
      thinking,
      tier: 'main',
      allowExternal,
      compactPromptBuilder: (maxInputTokens) => {
        const totalCharBudget = Math.floor(maxInputTokens * 2.1);
        const fixedChars =
          systemInstruction.length + query.length + extraNotes.length + 1200;
        const availableContextChars = totalCharBudget - fixedChars;
        if (availableContextChars < 2000) {
          return null;
        }
        const compactContext = buildLegalContext(
          normalizedActs,
          `${query}\n${extraNotes}`,
          {
            maxContextChars: availableContextChars,
            includeArchived: Boolean(includeArchived),
          },
        );
        return {
          system: systemInstruction,
          prompt: buildAnalyzeUserPrompt({
            legalContextText: compactContext.contextText,
            userQuery: query,
            extraNotes,
          }),
        };
      },
    });

    const rawText = llmResult.text.trim();
    if (!rawText) {
      res.status(502).json({
        error: 'Модель вернула пустой ответ. Попробуйте уточнить запрос.',
      });
      return;
    }

    const styleAudit = auditAiCliches(rawText);
    const isOwner = accessCheck.isPrimaryOwner || accessCheck.isFullOwner;

    res.json({
      text: rawText,
      styleAudit,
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

    const effectiveChamberId =
      accessCheck.chamberId ||
      (accessCheck.isPrimaryOwner && typeof requestedChamberId === 'string'
        ? requestedChamberId
        : '');

    const allowExternal = await fetchChamberAllowExternalAi(
      accessCheck.idToken,
      effectiveChamberId,
    );

    const llmResult = await generateWithRouter({
      prompt: `Отредактируй следующий юридический текст, не меняя НИ ОДНОЙ ссылки на статьи, номера НПА, даты, факты, пометки [ПРОВЕРИТЬ ПО ИГРОВОМУ ЗАКОНОДАТЕЛЬСТВУ] и юридические выводы.
Убери любые нейросетевые клише («стоит отметить», «важно подчеркнуть», «несомненно», «играет ключевую роль», «подводя итог»), сократи избыточные длинные тире, объедини излишне однотипные буллиты в живую связную юридическую прозу, убери пафосные прилагательные и оставь сухой, точный язык практикующего судьи или юриста.

ТЕКСТ ДЛЯ РЕДАКТУРЫ:
${text.trim()}`,
      thinking: 'LOW',
      tier: 'check',
      allowExternal,
    });

    const cleaned = llmResult.text.trim();
    if (!cleaned) {
      res.status(502).json({ error: 'Не удалось выполнить редактуру текста.' });
      return;
    }

    const isOwner = accessCheck.isPrimaryOwner || accessCheck.isFullOwner;

    res.json({
      text: cleaned,
      styleAudit: auditAiCliches(cleaned),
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
    if (err instanceof LlmClientFatalError || err instanceof LlmExhaustedError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: `Ошибка редактуры стиля: ${message}` });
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
