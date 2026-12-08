import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chunkTextForFirestore,
  parseLegislationText,
  reconstructTextFromChunks,
} from './legalParser';
import { buildLegalContext } from './legalRetriever';
import { auditAiCliches } from './antiAiStyle';
import type { LawAct } from '../types/legal';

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
