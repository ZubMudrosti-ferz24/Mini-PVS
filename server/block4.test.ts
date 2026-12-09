import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatPartialStructuredAnalysisToMarkdown,
  buildFollowupSystemInstruction,
  buildFollowupUserPrompt,
} from './legalPrompt';
import {
  generateStreamWithRouter,
  HttpStatusError,
  ProviderStreamAbortedError,
  clearQuarantine,
  type LlmConfig,
} from './llm';
import {
  clearMemoryAuditLogs,
  parseServiceAccountEnv,
  readAuditLogsForChamber,
  writeAuditLogEntry,
} from './firebaseAdmin';
import {
  buildExportHeaderData,
  parseMarkdownBlocks,
  ROLEPLAY_DISCLAIMER_TEXT,
} from '../src/utils/documentExport';

function createStreamTestConfig(): LlmConfig {
  return {
    geminiApiKey: 'key-main',
    geminiApiKeyBackup: '',
    modelMain: 'gemini-4-hydrogen',
    modelFallback: 'gemini-3.5-flash',
    modelCheck: 'gemini-3.5-flash-lite',
    externalSlots: [],
  };
}

test('generateStreamWithRouter streams chunks and switches on 429 before first token', async () => {
  clearQuarantine();
  const chunks: string[] = [];

  const result = await generateStreamWithRouter(
    {
      prompt: 'Тестовый запрос',
      tier: 'main',
    },
    {
      onChunk: (_full, delta) => chunks.push(delta),
    },
    {
      config: createStreamTestConfig(),
      sleep: async () => {},
      callGeminiStream: async ({ model, onText }) => {
        if (model === 'gemini-4-hydrogen') {
          throw new HttpStatusError(429, 'RESOURCE_EXHAUSTED');
        }
        onText?.('Первая часть. ', 'Первая часть. ');
        onText?.('Первая часть. Вторая часть.', 'Вторая часть.');
        return {
          text: 'Первая часть. Вторая часть.',
          usage: {
            promptTokens: 50,
            candidatesTokens: 20,
            cachedTokens: 0,
            totalTokens: 70,
          },
        };
      },
    },
  );

  assert.equal(chunks.join(''), 'Первая часть. Вторая часть.');
  assert.equal(result.meta.model, 'gemini-3.5-flash');
  assert.equal(result.meta.fallbackUsed, true);
});

test('generateStreamWithRouter returns partial text cleanly when aborted', async () => {
  clearQuarantine();
  const ac = new AbortController();

  const result = await generateStreamWithRouter(
    {
      prompt: 'Длинный запрос',
      tier: 'main',
      signal: ac.signal,
    },
    {
      onChunk: () => {
        ac.abort();
      },
    },
    {
      config: createStreamTestConfig(),
      callGeminiStream: async ({ onText }) => {
        onText?.('Начало анализа', 'Начало анализа');
        throw new ProviderStreamAbortedError('Начало анализа', {
          promptTokens: 100,
          candidatesTokens: 10,
          cachedTokens: 0,
          totalTokens: 110,
        });
      },
    },
  );

  assert.equal(result.aborted, true);
  assert.equal(result.text, 'Начало анализа');
});

test('formatPartialStructuredAnalysisToMarkdown progressively formats partial JSON stream', () => {
  const partialJson =
    '{"briefConclusion":"Задержание незаконно.\\nНарушен порядок.","establishedFacts":"Установлено, что';
  const rendered = formatPartialStructuredAnalysisToMarkdown(partialJson);
  assert.ok(rendered);
  assert.match(rendered, /## 1\. Краткий вывод/);
  assert.match(rendered, /Задержание незаконно\./);
  assert.match(rendered, /## 2\. Установленные обстоятельства/);
  assert.match(rendered, /Установлено, что/);
});

test('buildFollowupUserPrompt keeps compact case conversation without full corpus', () => {
  const sys = buildFollowupSystemInstruction();
  assert.match(sys, /Orlando/i);

  const prompt = buildFollowupUserPrompt({
    caseSummary: 'Краткая фабула дела об увольнении.',
    history: [
      { role: 'user', text: 'Проверь законность увольнения.' },
      { role: 'model', text: 'Увольнение незаконно без приказа.' },
    ],
    question: 'Какая компенсация предусмотрена по ст. 15 ТК?',
    matchedExcerptsText: '[ТК SA · Ст. 15]\nТекст статьи.',
  });

  assert.match(prompt, /КОНТЕКСТ ДЕЛА/);
  assert.match(prompt, /ИСТОРИЯ РАЗБОРА/);
  assert.match(prompt, /Какая компенсация предусмотрена/);
  assert.match(prompt, /ТК SA · Ст\. 15/);
});

test('documentExport header & markdown block parser include date and roleplay disclaimer', () => {
  const header = buildExportHeaderData({
    title: 'Постановление №12',
    mode: 'document',
    documentType: 'Постановление Верховного суда',
    content: '# Заголовок\n\n- Пункт **первый**\n\nОбычный абзац.',
    date: new Date('2026-12-09T10:00:00Z'),
  });

  assert.equal(header.documentTitle, 'Постановление №12');
  assert.equal(header.disclaimer, ROLEPLAY_DISCLAIMER_TEXT);
  assert.match(header.disclaimer, /вымышленный документ для ролевой игры/i);
  assert.match(header.dateLabel, /2026/);

  const blocks = parseMarkdownBlocks('# Заголовок\n\n- Пункт **первый**\n\nОбычный абзац.');
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0].type, 'heading');
  assert.equal(blocks[1].type, 'bullet');
  assert.equal(blocks[1].runs[1].bold, true);
  assert.equal(blocks[2].type, 'paragraph');
});

test('parseServiceAccountEnv validates JSON and writeAuditLogEntry falls back cleanly in memory', async () => {
  assert.equal(parseServiceAccountEnv(''), null);
  assert.equal(parseServiceAccountEnv('invalid-json'), null);

  const validSa = parseServiceAccountEnv(
    JSON.stringify({
      project_id: 'demo-proj',
      client_email: 'bot@demo-proj.iam.gserviceaccount.com',
      private_key: '-----BEGIN PRIVATE KEY-----\\nABC\\n-----END PRIVATE KEY-----\\n',
    }),
  );
  assert.ok(validSa);
  assert.equal(validSa.projectId, 'demo-proj');
  assert.ok(validSa.privateKey?.includes('\nABC\n'));

  clearMemoryAuditLogs();
  const prevSa = process.env.FIREBASE_SERVICE_ACCOUNT;
  delete process.env.FIREBASE_SERVICE_ACCOUNT;
  try {
    const res = await writeAuditLogEntry('orlando_test', {
      uid: 'u1',
      userEmail: 'judge@example.com',
      mode: 'analysis',
      provider: 'Gemini',
      providerType: 'gemini',
      model: 'gemini-4-hydrogen',
      fallbackUsed: false,
      externalUsed: false,
      promptTokens: 500,
      cachedTokens: 200,
      candidatesTokens: 150,
      totalTokens: 650,
    });
    assert.equal(res.persistent, false);

    const logs = await readAuditLogsForChamber('orlando_test', 10);
    assert.equal(logs.persistent, false);
    assert.equal(logs.entries.length, 1);
    assert.equal(logs.entries[0].userEmail, 'judge@example.com');
    assert.equal(logs.entries[0].totalTokens, 650);
  } finally {
    if (prevSa !== undefined) process.env.FIREBASE_SERVICE_ACCOUNT = prevSa;
  }
});
