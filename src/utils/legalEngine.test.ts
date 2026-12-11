import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chunkTextForFirestore,
  parseLegislationText,
  reconstructTextFromChunks,
} from './legalParser';
import {
  buildLegalContext,
  DEFAULT_RETRIEVAL_CONTEXT_CHARS,
  extractExplicitArticleNumbers,
} from './legalRetriever';
import {
  auditAiCliches,
  extractRewrittenParagraphBlocks,
  findProblematicParagraphs,
  reassembleParagraphs,
} from './antiAiStyle';
import { HIERARCHY_LABELS, HIERARCHY_LEVELS, type LawAct } from '../types/legal';

test('parseLegislationText extracts numbered articles and chapters accurately', () => {
  const sample = `Глава I. Общие положения
Статья 1. Основные начала
Правосудие осуществляется только судом.
Статья 2.1. Порядок задержания
Сотрудник обязан разъяснить права задержанному.`;

  const segments = parseLegislationText(sample);
  assert.equal(segments.length, 2);
  assert.equal(segments[0].articleNumber, 'Ст. 1');
  assert.equal(segments[0].heading, 'Основные начала');
  assert.match(segments[0].content, /Глава I/);
  assert.equal(segments[1].articleNumber, 'Ст. 2.1');
  assert.equal(segments[1].heading, 'Порядок задержания');
});

test('chunkTextForFirestore and reconstructTextFromChunks round-trip large text identically', () => {
  const line = 'Статья 10. Положение о судопроизводстве штата San Andreas.\n';
  const largeText = line.repeat(200);
  const chunks = chunkTextForFirestore(largeText, 1200);
  assert.ok(chunks.length > 5);
  assert.ok(chunks.every((c) => c.length <= 1200));

  const reversed = chunks
    .map((content, chunkIndex) => ({ chunkIndex, content }))
    .reverse();
  const rebuilt = reconstructTextFromChunks(reversed);
  assert.equal(rebuilt, largeText);
});

test('buildLegalContext prioritizes active acts, flags unverified editions, and retrieves matching articles', () => {
  const constitutionText = `Статья 1. Высшая юридическая сила
Конституция имеет высшую силу на территории штата San Andreas.`;
  const criminalFiller = Array.from({ length: 40 }, (_, idx) => {
    const num = idx + 1;
    if (num === 17) {
      return `Статья 17. Превышение должностных полномочий\nНаказывается отстранением от службы.`;
    }
    return `Статья ${num}. Типовая норма ${num}\nРегулирует общий порядок обращения имущества в штате ${'текст '.repeat(35)}.`;
  }).join('\n');

  const acts: LawAct[] = [
    {
      id: 'act_const',
      chamberId: 'orlando',
      title: 'Конституция штата San Andreas',
      shortCode: 'Конституция SA',
      hierarchyLevel: 1,
      editionDate: '2026-01-15',
      editionStatus: 'active',
      articleCount: 1,
      charCount: constitutionText.length,
      chunkCount: 1,
      fullText: constitutionText,
      articles: parseLegislationText(constitutionText),
      authorId: 'u1',
      createdAtMs: 1,
      updatedAtMs: 1,
    },
    {
      id: 'act_uk',
      chamberId: 'orlando',
      title: 'Уголовный Кодекс штата San Andreas',
      shortCode: 'УК SA',
      hierarchyLevel: 2,
      editionDate: '2026-02-01',
      editionStatus: 'unverified',
      articleCount: 40,
      charCount: criminalFiller.length,
      chunkCount: 1,
      fullText: criminalFiller,
      articles: parseLegislationText(criminalFiller),
      authorId: 'u1',
      createdAtMs: 1,
      updatedAtMs: 1,
    },
  ];

  const result = buildLegalContext(
    acts,
    'Применяется ли ст. 17 о превышении полномочий?',
    { maxContextChars: 3500 },
  );

  assert.equal(result.usedFullCorpus, false);
  assert.ok(result.warnings.some((w) => w.includes('не подтверждена')));
  assert.match(result.contextText, /Статья 17\. Превышение должностных полномочий/);
  assert.ok(result.matchedRefs.some((r) => r.articleNumber === 'Ст. 17'));
});

test('auditAiCliches flags Russian AI clichés and approves clean judicial prose', () => {
  const aiText =
    'Стоит отметить, что в современном мире закон играет ключевую роль. Это не просто правило, это — основа порядка.';
  const badAudit = auditAiCliches(aiText);
  assert.equal(badAudit.clean, false);
  assert.ok(badAudit.foundCliches.includes('стоит отметить'));
  assert.equal(badAudit.hasAntithesisTemplate, true);

  const humanLegalText =
    'Суд установил, что процессуальный порядок задержания нарушен. Согласно статье 14 Процессуального кодекса штата San Andreas, сотрудник обязан разъяснить основания задержания до начала обыска. В материалах дела видеозапись отсутствует, что требует дополнительной проверки.';
  const goodAudit = auditAiCliches(humanLegalText);
  assert.equal(goodAudit.clean, true);
  assert.equal(goodAudit.foundCliches.length, 0);
});

test('8-tier San Andreas NPA hierarchy defines all levels а-ж and prioritizes higher levels cleanly', () => {
  assert.deepEqual(HIERARCHY_LEVELS, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.match(HIERARCHY_LABELS[1], /а\) Конституция штата Сан-Андреас/);
  assert.match(HIERARCHY_LABELS[8], /ж\) Локальные нормативные акты государственных органов \(уставы\)/);

  const charterText = 'Статья 1. Внутренний устав департамента\nОпределяет порядок несения службы.';
  const constText = 'Статья 1. Конституционные основы\nОпределяет порядок несения службы в штате.';

  const acts: LawAct[] = [
    {
      id: 'local_charter',
      chamberId: 'orlando',
      title: 'Устав LSPD',
      shortCode: 'Устав LSPD',
      hierarchyLevel: 8,
      editionDate: '2026-01-01',
      editionStatus: 'active',
      articleCount: 1,
      charCount: charterText.length,
      chunkCount: 1,
      fullText: charterText,
      articles: parseLegislationText(charterText),
      authorId: 'u1',
      createdAtMs: 1,
      updatedAtMs: 1,
    },
    {
      id: 'const_sa',
      chamberId: 'orlando',
      title: 'Конституция штата San Andreas',
      shortCode: 'Конституция SA',
      hierarchyLevel: 1,
      editionDate: '2026-01-01',
      editionStatus: 'active',
      articleCount: 1,
      charCount: constText.length,
      chunkCount: 1,
      fullText: constText,
      articles: parseLegislationText(constText),
      authorId: 'u1',
      createdAtMs: 1,
      updatedAtMs: 1,
    },
  ];

  const result = buildLegalContext(acts, 'Порядок несения службы', { maxContextChars: 5000 });
  assert.equal(result.includedActTitles[0], 'Конституция штата San Andreas');
  assert.match(result.contextText, /ж\) Локальные нормативные акты/);
});

test('extractExplicitArticleNumbers captures article numbers while ignoring calendar dates', () => {
  const nums = extractExplicitArticleNumbers(
    'Событие произошло 07.12.2026. Истец ссылается на ст. 12.3 и статью 14 Процессуального кодекса.',
  );
  assert.ok(nums.includes('12.3'));
  assert.ok(nums.includes('14'));
  assert.equal(nums.includes('07.12.2026'), false);
  assert.equal(nums.includes('7.12.2026'), false);
});

test('buildLegalContext resolves 1-hop cross-references in selective mode, passes tiny corpus fully, and keeps deterministic act order', () => {
  assert.equal(DEFAULT_RETRIEVAL_CONTEXT_CHARS, 52_000);

  const pkText = [
    'Статья 10. Доказательства по делу\nСм. ст. 25 настоящего Кодекса о допустимости видеозаписи.',
    'Статья 25. Бодикамера и допустимость записей\nЗапись с бодикамеры обязательна при каждом задержании.',
    'Статья 99. Заключительные положения\nНе относится к спору.',
  ].join('\n');

  const smallActs: LawAct[] = [
    {
      id: 'b_pk',
      chamberId: 'orlando',
      title: 'Процессуальный кодекс SA',
      shortCode: 'ПК SA',
      hierarchyLevel: 3,
      editionDate: '2026-01-10',
      editionStatus: 'active',
      articleCount: 3,
      charCount: pkText.length,
      chunkCount: 1,
      fullText: pkText,
      articles: parseLegislationText(pkText),
      authorId: 'u1',
      createdAtMs: 1,
      updatedAtMs: 1,
    },
    {
      id: 'a_const',
      chamberId: 'orlando',
      title: 'Конституция SA',
      shortCode: 'Конституция SA',
      hierarchyLevel: 1,
      editionDate: '2026-01-01',
      editionStatus: 'active',
      articleCount: 1,
      charCount: 80,
      chunkCount: 1,
      fullText: 'Статья 1. Права человека\nПрава граждан защищаются судом.',
      articles: parseLegislationText('Статья 1. Права человека\nПрава граждан защищаются судом.'),
      authorId: 'u1',
      createdAtMs: 1,
      updatedAtMs: 1,
    },
  ];

  // Крошечная база помещается в бюджет целиком: подаётся вся (режим «вся база»)
  const fullResult = buildLegalContext(smallActs, 'Нарушена ст. 10 ПК SA при задержании');
  assert.equal(fullResult.usedFullCorpus, true);
  assert.equal(fullResult.mode, 'full');
  assert.match(fullResult.contextText, /Статья 99\. Заключительные положения/);

  // В режиме отбора ст. 25 подтягивается 1-шаговой перекрёстной ссылкой из ст. 10
  const result = buildLegalContext(smallActs, 'Нарушена ст. 10 ПК SA при задержании', {
    allowFullCorpus: false,
  });
  assert.equal(result.usedFullCorpus, false);
  assert.match(result.contextText, /Статья 10\. Доказательства по делу/);
  assert.match(result.contextText, /Статья 25\. Бодикамера и допустимость записей/);
  assert.equal(result.includedActTitles[0], 'Конституция SA');

  const registryHeaderIdx = result.contextText.indexOf('=== РЕЕСТР ЗАГРУЖЕННЫХ НПА');
  const constRegIdx = result.contextText.indexOf('- Конституция SA');
  const pkRegIdx = result.contextText.indexOf('- Процессуальный кодекс SA');
  assert.ok(registryHeaderIdx === 0);
  assert.ok(constRegIdx < pkRegIdx);
});

test('findProblematicParagraphs isolates only cliché paragraphs and preserves clean paragraphs intact', () => {
  const cleanDoc = 'Суд рассмотрел жалобу истца.\n\nНарушений процессуальных сроков не выявлено.';
  const cleanScan = findProblematicParagraphs(cleanDoc);
  assert.equal(cleanScan.clean, true);
  assert.deepEqual(cleanScan.problematicIndices, []);

  const mixedDoc = [
    'Суд изучил материалы жалобы и установил факт задержания гражданина.',
    'Стоит отметить, что данный вопрос играет ключевую роль в правоприменении.',
    'На основании статьи 14 ПК SA требования истца подлежат удовлетворению.',
  ].join('\n\n');

  const dirtyScan = findProblematicParagraphs(mixedDoc);
  assert.equal(dirtyScan.clean, false);
  assert.deepEqual(dirtyScan.problematicIndices, [1]);

  const modelOutput =
    '<<<P_1>>>\nУказанное обстоятельство имеет существенное значение для оценки законности задержания.\n<<<END_P_1>>>';
  const blocks = extractRewrittenParagraphBlocks(modelOutput, dirtyScan.problematicIndices);
  assert.ok(blocks !== null);

  const rebuilt = reassembleParagraphs(dirtyScan.paragraphs, blocks);
  const rebuiltParagraphs = rebuilt.split('\n\n');
  assert.equal(rebuiltParagraphs[0], dirtyScan.paragraphs[0]);
  assert.equal(rebuiltParagraphs[2], dirtyScan.paragraphs[2]);
  assert.equal(auditAiCliches(rebuilt).clean, true);
});
