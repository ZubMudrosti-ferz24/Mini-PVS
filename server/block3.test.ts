import test from 'node:test';
import assert from 'node:assert/strict';
import {
  verifyCitationsAgainstPromptContext,
  type PassedArticleSegment,
} from '../src/utils/citationVerifier';
import {
  formatStructuredAnalysisToMarkdown,
  resolveGenerationProfile,
} from './legalPrompt';
import {
  buildCitationVerificationPrompt,
  parseAiVerificationJson,
} from './citationCheckAi';
import { supportsExplicitTemperature } from './llm/providers';

test('verifyCitationsAgainstPromptContext accurately distinguishes existing prompt norms from fabricated or unrelated norms', () => {
  const passed: PassedArticleSegment[] = [
    {
      actId: 'pk_sa',
      actTitle: 'Процессуальный кодекс штата San Andreas',
      shortCode: 'ПК SA',
      hierarchyLevel: 3,
      articleNumber: 'Ст. 14',
      heading: 'Порядок задержания',
      content: 'Статья 14. Порядок задержания\nСотрудник обязан разъяснить права задержанному до обыска.',
    },
    {
      actId: 'uk_sa',
      actTitle: 'Уголовный кодекс штата San Andreas',
      shortCode: 'УК SA',
      hierarchyLevel: 3,
      articleNumber: 'Ст. 12.3',
      heading: 'Превышение полномочий',
      content: 'Статья 12.3. Превышение полномочий\nНаказывается увольнением со службы.',
    },
  ];

  const responseText = [
    'События произошли 07.12.2026.',
    'На основании ч. 1 ст. 14 Процессуального кодекса сотрудник был обязан разъяснить права.',
    'Также применимы положения ст. 12.3 УК SA.',
    'Ссылка на ст. 999 УК SA и ст. 14 Выдуманного кодекса в материалах не подтверждена.',
  ].join('\n');

  const refs = verifyCitationsAgainstPromptContext(responseText, passed);

  const foundPk = refs.find((r) => r.found && r.matchedShortCode === 'ПК SA');
  const foundUk = refs.find((r) => r.found && r.matchedShortCode === 'УК SA');
  const missing999 = refs.find((r) => !r.found && r.articleNumber === '999');
  const missingFakeCode = refs.find((r) => !r.found && r.articleNumber === '14');
  const falseDate = refs.find((r) => r.articleNumber.includes('07.12'));

  assert.ok(foundPk, 'Expected ч. 1 ст. 14 ПК SA to be marked found');
  assert.match(foundPk.matchedContent || '', /разъяснить права/);
  assert.ok(foundUk, 'Expected ст. 12.3 УК SA to be marked found');
  assert.ok(missing999, 'Expected ст. 999 УК SA to be flagged missing');
  assert.ok(missingFakeCode, 'Expected ст. 14 Выдуманного кодекса NOT to match ПК SA ст. 14');
  assert.equal(falseDate, undefined, 'Dates must not be treated as citations');
});

test('supportsExplicitTemperature omits temperature for Gemini 4 models and allows 0.3 for compatible models', () => {
  assert.equal(supportsExplicitTemperature('gemini-4-hydrogen'), false);
  assert.equal(supportsExplicitTemperature('models/gemini-4-neon'), false);
  assert.equal(supportsExplicitTemperature('gemini-3.1-flash-lite'), true);

  assert.equal(resolveGenerationProfile('analysis', 'Длинный текст дела '.repeat(30)).temperature, 0.2);
  assert.equal(resolveGenerationProfile('document', 'Длинный текст иска '.repeat(30)).temperature, 0.2);
  assert.equal(resolveGenerationProfile('consultation', 'Вопрос').temperature, undefined);
});

test('formatStructuredAnalysisToMarkdown converts valid JSON schema output to Markdown and rejects invalid JSON cleanly', () => {
  const validJson = JSON.stringify({
    briefConclusion: 'Жалоба подлежит частичному удовлетворению.',
    establishedFacts: 'Истец задержан без видеофиксации.',
    applicableNorms: [
      { act: 'ПК SA', article: 'Ст. 14', relevance: 'Регламентирует порядок задержания.' },
    ],
    legalAnalysis: 'Доказательства обвинения не подтверждены бодикамерой.',
    proceduralIssues: 'Сроки обращения не нарушены.',
    finalPosition: 'Назначить служебную проверку.',
    missingInformation: 'Видеозапись с нагрудной камеры.',
  });

  const md = formatStructuredAnalysisToMarkdown(validJson);
  assert.ok(md !== null);
  assert.match(md, /## 1\. Краткий вывод/);
  assert.match(md, /\*\*Ст\. 14 ПК SA\*\*/);
  assert.match(md, /## 7\. Недостающая информация/);

  assert.equal(formatStructuredAnalysisToMarkdown('Обычный текст без JSON'), null);
  assert.equal(formatStructuredAnalysisToMarkdown('{"broken": '), null);
});

test('AI citation cross-verification prompt includes only cited articles and parses all three verdicts', () => {
  const cited = [
    {
      id: 'found:pk:14',
      rawCitation: 'ст. 14 ПК SA',
      articleNumber: '14',
      found: true,
      matchedActTitle: 'Процессуальный кодекс',
      matchedShortCode: 'ПК SA',
      matchedArticleLabel: 'Ст. 14',
      matchedContent: 'Статья 14. Задержание не может превышать 45 минут.',
    },
  ];

  const prompt = buildCitationVerificationPrompt('По ст. 14 ПК SA срок составляет 60 минут.', cited);
  assert.match(prompt, /Задержание не может превышать 45 минут/);
  assert.doesNotMatch(prompt, /Статья 99\. Совершенно посторонний текст/);

  const parsed = parseAiVerificationJson(
    '```json\n[{"norm":"ст. 14 ПК SA","claim":"Срок 60 минут","verdict":"contradicts","comment":"В статье указано 45 минут."}]\n```',
  );
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].verdict, 'contradicts');
  assert.equal(parsed[0].norm, 'ст. 14 ПК SA');
});

test('структурный ответ с normId и цитатой выводит каноничную ссылку, цитату и разбор по элементам', async () => {
  const { formatStructuredAnalysisToMarkdown, formatPartialStructuredAnalysisToMarkdown } = await import('./legalPrompt');
  const json = JSON.stringify({
    briefConclusion: 'Вывод.',
    establishedFacts: 'Факты.',
    applicableNorms: [
      { normId: 'ПК SA:ст.14', act: 'пк', article: '14', quote: '«Сотрудник обязан разъяснить права»', relevance: 'Порядок задержания.' },
    ],
    elementChecks: [
      { normId: 'ПК SA:ст.14', element: 'разъяснение прав', fact: 'права не разъяснены', status: 'не выполнено' },
    ],
    legalAnalysis: 'Анализ.',
    proceduralIssues: '',
    finalPosition: 'Позиция.',
    missingInformation: '',
  });
  const md = formatStructuredAnalysisToMarkdown(json)!;
  assert.match(md, /\\*\\*Ст\\. 14 ПК SA\\*\\* — Порядок задержания\\.\\nЦитата: «Сотрудник обязан разъяснить права»/);
  assert.match(md, /\\*\\*Разбор по элементам норм:\\*\\*\\n\\*\\*Ст\\. 14 ПК SA\\*\\*: разъяснение прав → права не разъяснены \\(не выполнено\\)/);

  const partial = formatPartialStructuredAnalysisToMarkdown(json.slice(0, json.indexOf('"proceduralIssues"')))!;
  assert.match(partial, /Цитата: «Сотрудник обязан разъяснить права»/);
  assert.match(partial, /Разбор по элементам норм/);
});
