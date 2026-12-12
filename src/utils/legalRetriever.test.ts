import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLegislationText } from './legalParser';
import {
  buildLegalContext,
  cleanQueryForSearch,
  extractStrictArticleNumbers,
  parseReadingMode,
  READING_MODE_CHARS,
  selectActsForIncidentDate,
} from './legalRetriever';
import type { LawAct } from '../types/legal';

function makeAct(id: string, shortCode: string, title: string, level: 1 | 2 | 3, text: string): LawAct {
  const articles = parseLegislationText(text);
  return {
    id,
    chamberId: 'c',
    title,
    shortCode,
    hierarchyLevel: level,
    editionDate: '2026-01-01',
    editionStatus: 'active',
    articleCount: articles.length,
    charCount: text.length,
    chunkCount: 1,
    fullText: text,
    articles,
    authorId: 'u',
    createdAtMs: 1,
    updatedAtMs: 1,
  };
}

function bigCode(prefix: string, count: number, filler = 400): string {
  return Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    return `Статья ${n}. ${prefix} норма ${n}\n${`Обычный текст ${prefix} ${n}. `.repeat(Math.ceil(filler / 25))}`;
  }).join('\n');
}

test('время, суммы и даты не становятся номерами статей и словами поиска', () => {
  const q = 'В 14.30 гражданин заплатил 2.5 млн, дата 07.12.2026, телефон 5551234.';
  assert.deepEqual(extractStrictArticleNumbers(q), []);
  const cleaned = cleanQueryForSearch(q);
  assert.doesNotMatch(cleaned, /14\.30|2\.5|5551234|07\.12\.2026/);
  assert.deepEqual(extractStrictArticleNumbers('нарушена ст. 12.3 и статья 14'), ['12.3', '14']);
  assert.deepEqual(cleanQueryForSearch('Нарушены пункты 2.10 и 12.30'), 'Нарушены пункты 2.10 и 12.30');
  assert.deepEqual(cleanQueryForSearch('Заседание в 14:30'), 'Заседание в ');
  assert.equal(cleanQueryForSearch('Встреча в 14.30 часов'), 'Встреча ');
  assert.equal(cleanQueryForSearch('Нарушены пункты 2.10 и 12.30'), 'Нарушены пункты 2.10 и 12.30');
});

test('в режиме отбора каждая статья подаётся с этикеткой и маркером конца, есть оглавление всей базы', () => {
  const uk = makeAct('uk', 'УК SA', 'Уголовный кодекс SA', 3, bigCode('Уголовная', 60));
  const pk = makeAct('pk', 'ПК SA', 'Процессуальный кодекс SA', 3, bigCode('Процессуальная', 60));
  const r = buildLegalContext([uk, pk], 'Что говорит ст. 7 УК SA?', { maxContextChars: 12_000, allowFullCorpus: false });
  assert.equal(r.mode, 'selected');
  assert.equal(r.tableOfContentsIncluded, true);
  assert.match(r.contextText, /=== ОГЛАВЛЕНИЕ БАЗЫ/);
  // оглавление знает про статьи, которых нет в выдержках
  assert.match(r.contextText, /\[УК SA\][^\n]*ст\.59/);
  assert.match(r.contextText, /\[НОРМА УК SA:ст\.7 \| Уголовный кодекс SA \|/);
  assert.match(r.contextText, /\[КОНЕЦ НОРМЫ УК SA:ст\.7\]/);
  const seg = r.selectedArticles.find((s) => s.normId === 'УК SA:ст.7');
  assert.ok(seg);
});

test('номер без указания акта не тянет эту статью из всех актов подряд', () => {
  const acts = ['a', 'b', 'c', 'd', 'e'].map((id, i) =>
    makeAct(id, `АКТ${i + 1}`, `Акт номер ${i + 1}`, 3, bigCode(`Раздел${id}`, 20)),
  );
  const r = buildLegalContext(acts, 'Нарушена ст. 5', { maxContextChars: 14_000, allowFullCorpus: false });
  const explicit = r.selectedArticles.filter((s) => s.articleNumber === 'Ст. 5');
  // понижено до «мягкого» уровня: статья может быть, но не вытесняет всё остальное
  assert.ok(r.includedArticleCount >= 1);
  assert.ok(explicit.length <= 5);
});

test('длинная важная статья подаётся частично с пометкой, а не пропадает молча', () => {
  const longBody = Array.from({ length: 120 }, (_, i) => `${i + 1}. Часть номер ${i + 1}. ${'слово '.repeat(40)}`).join('\n');
  const act = makeAct('big', 'БК SA', 'Большой кодекс SA', 3, `Статья 1. Малая\nТекст.\nСтатья 2. Огромная статья\n${longBody}\nСтатья 3. Конец\nТекст.`);
  const r = buildLegalContext([act], 'Применить ст. 2 БК SA', { maxContextChars: 9_000, allowFullCorpus: false });
  const seg = r.selectedArticles.find((s) => s.articleNumber === 'Ст. 2');
  assert.ok(seg, 'статья 2 должна попасть в контекст');
  assert.equal(seg!.partial, true);
  assert.match(r.contextText, /ПОДАНА ЧАСТИЧНО/);
  assert.match(r.contextText, /ПОДАН НЕ ПОЛНОСТЬЮ/);
  assert.ok(r.omitted.some((o) => o.reason === 'partial' && o.articleNumber === 'Ст. 2'));
  assert.ok(r.warnings.some((w) => w.includes('не полностью')));
});

test('важные статьи, которые не помещаются совсем, попадают в предупреждения', () => {
  const act = makeAct('x', 'ХК SA', 'Хороший кодекс SA', 3, bigCode('Хорошая', 40, 1500));
  const r = buildLegalContext([act], 'ст. 3 ст. 4 ст. 5 ст. 6 ст. 7 ст. 8', { maxContextChars: 5_200, allowFullCorpus: false });
  assert.ok(r.omitted.length > 0);
  assert.ok(r.warnings.some((w) => w.includes('Не поместились') || w.includes('не полностью')));
});

test('утратившие силу статьи не подаются в режиме отбора, но видны в оглавлении', () => {
  const act = makeAct('r', 'РК SA', 'Рабочий кодекс SA', 3,
    'Статья 1. Старая норма об оружии\nУтратила силу.\nСтатья 2. Новая норма об оружии\nПрименение оружия разрешено при обороне.\n' + bigCode('Прочая', 30, 300).replace(/Статья (\d+)\./g, (_m, n) => `Статья ${Number(n) + 10}.`));
  const r = buildLegalContext([act], 'применение оружия при обороне', { maxContextChars: 6_000, allowFullCorpus: false });
  assert.ok(!r.selectedArticles.some((s) => s.articleNumber === 'Ст. 1'));
  assert.match(r.contextText, /ст\.1 Старая норма об оружии \(утратила силу\)/);
  assert.ok(r.selectedArticles.some((s) => s.articleNumber === 'Ст. 2'));
});

test('подсказки планировщика поднимают статьи, которых нет в рассказе дела', () => {
  const act = makeAct('p', 'ПК SA', 'Процессуальный кодекс SA', 3,
    bigCode('Иная', 50, 500).replace('Статья 33. Иная норма 33', 'Статья 33. Допустимость доказательств'));
  const without = buildLegalContext([act], 'Он выстрелил и убежал', { maxContextChars: 8_000, allowFullCorpus: false });
  const withHints = buildLegalContext([act], 'Он выстрелил и убежал', {
    maxContextChars: 8_000,
    allowFullCorpus: false,
    plannerHints: { articles: [{ act: 'ПК SA', article: '33' }], terms: ['допустимость доказательств'] },
  });
  assert.ok(withHints.selectedArticles.some((s) => s.articleNumber === 'Ст. 33'));
  assert.ok(!without.selectedArticles.some((s) => s.articleNumber === 'Ст. 33'));
});

test('порядок актов и статей в режиме «вся база» не зависит от запроса (стабильно для кэша)', () => {
  const a = makeAct('a', 'А SA', 'Акт А', 3, bigCode('А', 5));
  const b = makeAct('b', 'Б SA', 'Акт Б', 2, bigCode('Б', 5));
  const r1 = buildLegalContext([a, b], 'первый вопрос про ст. 2', { maxContextChars: 100_000 });
  const r2 = buildLegalContext([b, a], 'совсем другой вопрос', { maxContextChars: 100_000 });
  assert.equal(r1.mode, 'full');
  assert.equal(r1.contextText, r2.contextText);
});

test('режимы чтения: значения по умолчанию и разбор', () => {
  assert.equal(parseReadingMode(undefined), 'balanced');
  assert.equal(parseReadingMode('MAX'), 'max');
  assert.equal(parseReadingMode('что-то'), 'balanced');
  assert.ok(READING_MODE_CHARS.economy < READING_MODE_CHARS.balanced);
  assert.ok(READING_MODE_CHARS.balanced < READING_MODE_CHARS.max);
});


test('retrieval does not impose a 45-article cutoff when context budget remains', () => {
  const act = makeAct('wide', 'ПК SA', 'Процессуальный кодекс SA', 3, bigCode('Релевантная', 70, 350));
  const result = buildLegalContext([act], 'релевантная норма', {
    maxContextChars: 100_000,
    allowFullCorpus: false,
  });
  assert.ok(result.includedArticleCount > 45, `expected >45 relevant articles, got ${result.includedArticleCount}`);
});

test('planner act hints must identify a specific act and cannot match by vague abbreviation', () => {
  const a = makeAct('a', 'ПК SA', 'Процессуальный кодекс SA', 3, bigCode('Общий', 12));
  const b = makeAct('b', 'УК SA', 'Уголовный кодекс SA', 3, bigCode('Общий', 12));
  const result = buildLegalContext([a, b], 'установить обстоятельства', {
    maxContextChars: 20_000,
    allowFullCorpus: false,
    plannerHints: { articles: [{ act: 'ПК', article: '7' }], terms: [] },
  });
  assert.ok(!result.selectedArticles.some((article) => article.articleNumber === 'Ст. 7'));
});

test('temporal selection chooses the edition effective on the event date, including currently archived editions', () => {
  const oldEdition = {
    ...makeAct('pc-old', 'ПК SA', 'Процессуальный кодекс', 3, 'Статья 1. Старая редакция нормы.'),
    editionStatus: 'archived' as const,
    effectiveFrom: '2026-01-01',
    effectiveSource: 'Официальная публикация, положение о вступлении в силу.',
    effectiveTo: '2026-10-31',
  };
  const currentEdition = {
    ...makeAct('pc-new', 'ПК SA', 'Процессуальный кодекс', 3, 'Статья 1. Новая редакция нормы.'),
    editionDate: '2026-11-01',
    effectiveFrom: '2026-11-01',
    effectiveSource: 'Официальная публикация, положение о вступлении в силу.',
  };
  const selected = selectActsForIncidentDate([oldEdition, currentEdition], '2026-10-15');
  assert.deepEqual(selected.acts.map((act) => act.id), ['pc-old']);
  assert.equal(selected.warnings.length, 0);
});

test('temporal selection fails closed when an edition has no confirmed effective date', () => {
  const undated = makeAct('pc-undated', 'ПК SA', 'Процессуальный кодекс', 3, 'Статья 1. Текст нормы.');
  const selected = selectActsForIncidentDate([undated], '2026-10-15');
  assert.deepEqual(selected.acts, []);
  assert.match(selected.warnings.join(' '), /отсутствует источник|не указана или некорректна дата действия/);
});

test('temporal selection excludes overlapping editions instead of guessing', () => {
  const first = {
    ...makeAct('law-a', 'Закон SA', 'Закон', 3, 'Статья 1. Первый текст.'),
    effectiveFrom: '2026-01-01',
    effectiveSource: 'Официальная публикация, положение о вступлении в силу.',
    effectiveTo: '2026-12-31',
  };
  const second = {
    ...makeAct('law-b', 'Закон SA', 'Закон', 3, 'Статья 1. Второй текст.'),
    effectiveFrom: '2026-06-01',
    effectiveSource: 'Официальная публикация, положение о вступлении в силу.',
  };
  const selected = selectActsForIncidentDate([first, second], '2026-07-01');
  assert.deepEqual(selected.acts, []);
  assert.match(selected.warnings.join(' '), /пересекающиеся интервалы/);
});

test('temporal selection rejects impossible calendar dates', () => {
  const selected = selectActsForIncidentDate([], '2026-02-30');
  assert.deepEqual(selected.acts, []);
  assert.match(selected.warnings.join(' '), /неверном формате/);
});

test('temporal edition groups do not merge distinct acts that share a generic short code', () => {
  const first = {
    ...makeAct('law-1', 'Закон SA', 'Закон о труде', 3, 'Статья 1. Трудовая норма.'),
    effectiveFrom: '2026-01-01',
    effectiveSource: 'Официальная публикация, положение о вступлении в силу.',
  };
  const second = {
    ...makeAct('law-2', 'Закон SA', 'Закон о транспорте', 3, 'Статья 1. Транспортная норма.'),
    effectiveFrom: '2026-01-01',
    effectiveSource: 'Официальная публикация, положение о вступлении в силу.',
  };
  const selected = selectActsForIncidentDate([first, second], '2026-05-01');
  assert.deepEqual(selected.acts.map((act) => act.id).sort(), ['law-1', 'law-2']);
});

test('buildLegalContext applies only the edition effective on the supplied incident date', () => {
  const oldEdition = {
    ...makeAct('pc-old-context', 'ПК SA', 'Процессуальный кодекс', 3, 'Статья 1. СТАРЫЙ ТЕКСТ НОРМЫ.'),
    editionStatus: 'archived' as const,
    effectiveFrom: '2026-01-01',
    effectiveSource: 'Официальная публикация, положение о вступлении в силу.',
    effectiveTo: '2026-10-31',
  };
  const currentEdition = {
    ...makeAct('pc-current-context', 'ПК SA', 'Процессуальный кодекс', 3, 'Статья 1. НОВЫЙ ТЕКСТ НОРМЫ.'),
    effectiveFrom: '2026-11-01',
    effectiveSource: 'Официальная публикация, положение о вступлении в силу.',
  };
  const result = buildLegalContext([oldEdition, currentEdition], 'ст. 1', {
    incidentDate: '2026-10-15',
    maxContextChars: 20_000,
  });
  assert.match(result.contextText, /СТАРЫЙ ТЕКСТ НОРМЫ/);
  assert.doesNotMatch(result.contextText, /НОВЫЙ ТЕКСТ НОРМЫ/);
  assert.match(result.warnings.join(' '), /2026-10-15/);
  assert.match(result.warnings.join(' '), /не проверяет подлинность/);
  assert.match(result.warnings.join(' '), /обратную силу закона/);
});

test('buildLegalContext never falls back to an undated current edition for a dated event', () => {
  const undated = makeAct('pc-unknown-context', 'ПК SA', 'Процессуальный кодекс', 3, 'Статья 1. НЕПОДТВЕРЖДЁННАЯ РЕДАКЦИЯ.');
  const result = buildLegalContext([undated], 'ст. 1', { incidentDate: '2026-10-15' });
  assert.deepEqual(result.selectedArticles, []);
  assert.doesNotMatch(result.contextText, /НЕПОДТВЕРЖДЁННАЯ РЕДАКЦИЯ/);
  assert.match(result.contextText, /Не найдено ни одной редакции/);
});

test('temporal selection rejects date intervals without a source reference', () => {
  const act = {
    ...makeAct('pc-no-source', 'ПК SA', 'Процессуальный кодекс', 3, 'Статья 1. Текст нормы.'),
    effectiveFrom: '2026-01-01',
  };
  const selected = selectActsForIncidentDate([act], '2026-05-01');
  assert.deepEqual(selected.acts, []);
  assert.match(selected.warnings.join(' '), /отсутствует источник/);
});
