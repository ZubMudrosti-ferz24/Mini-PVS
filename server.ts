import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import { buildLegalContext } from './src/utils/legalRetriever';
import { parseLegislationText } from './src/utils/legalParser';
import { auditAiCliches } from './src/utils/antiAiStyle';
import { buildAnalyzeUserPrompt, buildSystemInstruction } from './server/legalPrompt';
import { verifyAnalyzeAccess } from './server/authGuard';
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
const MODEL_NAME = 'gemini-4-hydrogen';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY_MISSING');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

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
  res.json({
    ok: true,
    hasApiKey: Boolean(process.env.GEMINI_API_KEY),
    model: MODEL_NAME,
  });
});

app.post('/api/analyze', async (req, res) => {
  try {
    const accessCheck = await verifyAnalyzeAccess(req.headers.authorization);
    if (!accessCheck.ok) {
      res.status(accessCheck.status).json({ error: accessCheck.error });
      return;
    }

    const {
      mode = 'analysis',
      documentType = '',
      query = '',
      extraNotes = '',
      includeArchived = false,
      acts = [],
      charter = null,
    } = req.body as {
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
        hierarchyLevel: ([1, 2, 3, 4, 5].includes(Number(a.hierarchyLevel))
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

    const ai = getGeminiClient();
    const response = await ai.models.generateContent({
      model: MODEL_NAME,
      contents: userPrompt,
      config: {
        systemInstruction,
        thinkingConfig: {
          thinkingLevel: ThinkingLevel.MEDIUM,
        },
      },
    });

    const rawText = (response.text || '').trim();
    if (!rawText) {
      res.status(502).json({
        error: 'Модель вернула пустой ответ. Попробуйте уточнить запрос.',
      });
      return;
    }

    const styleAudit = auditAiCliches(rawText);

    res.json({
      text: rawText,
      styleAudit,
      contextMeta: {
        usedFullCorpus: contextResult.usedFullCorpus,
        includedActTitles: contextResult.includedActTitles,
        matchedRefs: contextResult.matchedRefs,
        warnings: contextResult.warnings,
        totalCorpusChars: contextResult.totalCorpusChars,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('Analyze endpoint error:', message);
    if (message === 'GEMINI_API_KEY_MISSING') {
      res.status(500).json({
        error: 'Ключ GEMINI_API_KEY не задан на сервере. Укажите его в Settings > Secrets.',
      });
      return;
    }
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

    const { text = '' } = req.body as { text?: string };
    if (!text || typeof text !== 'string' || text.trim().length < 20) {
      res.status(400).json({ error: 'Передайте текст документа для редактуры стиля.' });
      return;
    }

    const ai = getGeminiClient();
    const response = await ai.models.generateContent({
      model: MODEL_NAME,
      contents: `Отредактируй следующий юридический текст, не меняя НИ ОДНОЙ ссылки на статьи, номера НПА, даты, факты, пометки [ПРОВЕРИТЬ ПО ИГРОВОМУ ЗАКОНОДАТЕЛЬСТВУ] и юридические выводы.
Убери любые нейросетевые клише («стоит отметить», «важно подчеркнуть», «несомненно», «играет ключевую роль», «подводя итог»), сократи избыточные длинные тире, объедини излишне однотипные буллиты в живую связную юридическую прозу, убери пафосные прилагательные и оставь сухой, точный язык практикующего судьи или юриста.

ТЕКСТ ДЛЯ РЕДАКТУРЫ:
${text.trim()}`,
      config: {
        thinkingConfig: {
          thinkingLevel: ThinkingLevel.LOW,
        },
      },
    });

    const cleaned = (response.text || '').trim();
    if (!cleaned) {
      res.status(502).json({ error: 'Не удалось выполнить редактуру текста.' });
      return;
    }

    res.json({
      text: cleaned,
      styleAudit: auditAiCliches(cleaned),
    });
  } catch (err) {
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
