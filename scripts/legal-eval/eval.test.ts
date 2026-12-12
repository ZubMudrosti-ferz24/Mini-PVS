import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { loadCorpus } from './corpus';
import { evaluateAnswer, flattenForEval } from './metrics';
import { compareRuns, renderComparisonMarkdown } from './compare';
import { renderReportMarkdown } from './report';
import { evaluateRetrieval } from './retrievalEval';
import { actsForCase, readCases, runEvaluation } from './runner';
import { runPipeline } from './pipeline';
import { buildJudgePrompt, judgeAnswer } from './judge';
import { ruRegex, splitSections } from './text';
import type { LlmGenerateParams, LlmGenerateResult } from '../../server/llm/types';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const acts = loadCorpus();
const cases = readCases(path.join(HERE, 'cases'));
const byId = (id: string) => cases.find((c) => c.id === id)!;
const ans = (set: string, id: string) => fs.readFileSync(path.join(HERE, 'fixtures', set, `${id}.md`), 'utf8');

function evalText(id: string, text: string) {
  const c = byId(id);
  const all = flattenForEval(actsForCase(c, acts));
  return evaluateAnswer({ evalCase: c, answer: { text }, passed: all, allSegments: all });
}

const profile = { readingMode: 'balanced' as const, planner: true, repair: true };

test('учебная база разбирается: пропусков нет, утратившая силу статья и пункты «1.1» распознаны', () => {
  const pk = acts.find((a) => a.shortCode === 'ПК')!;
  assert.deepEqual(pk.articles.filter((a) => !a.isPreamble).map((a) => a.articleNumber), [
    'Ст. 10', 'Ст. 11', 'Ст. 12', 'Ст. 13', 'Ст. 14', 'Ст. 15', 'Ст. 16', 'Ст. 17', 'Ст. 18', 'Ст. 19',
  ]);
  assert.equal(pk.articles.find((a) => a.articleNumber === 'Ст. 17')?.repealed, true);
  const zchp = acts.find((a) => a.shortCode === 'ЗоЧП')!;
  assert.ok(zchp.articles.some((a) => a.articleNumber === 'Ст. 2.3.1'));
});

test('русские \\w и \\b работают в шаблонах оценщика', () => {
  assert.ok(ruRegex('утратил\\w*\\s+сил').test('утратила силу'));
  assert.ok(ruRegex('\\bосудить\\b').test('надо осудить смита'));
  assert.ok(!ruRegex('\\bосудить\\b').test('переосудить'));
});

test('образцы «хороших» ответов зачтены без критических ошибок (калибровка)', async () => {
  const run = await runEvaluation({
    cases, acts, label: 'good', model: 'fixture', source: 'replay', profile,
    answersDir: path.join(HERE, 'fixtures', 'good'),
  });
  for (const c of run.cases) {
    assert.equal(c.errors.filter((e) => e.severity === 'critical').length, 0, `${c.caseId}: ${JSON.stringify(c.errors)}`);
    assert.ok(c.pass, `${c.caseId} не зачтено: ${c.score}`);
  }
  assert.ok(run.summary.avgScore >= 0.95);
});

test('образцы «плохих» ответов не зачтены и содержат критические ошибки', async () => {
  const run = await runEvaluation({
    cases, acts, label: 'bad', model: 'fixture', source: 'replay', profile,
    answersDir: path.join(HERE, 'fixtures', 'bad'),
  });
  for (const c of run.cases) {
    assert.equal(c.pass, false, `${c.caseId} зачтён`);
    assert.ok(c.errors.some((e) => e.severity === 'critical'), `${c.caseId}: нет критических ошибок`);
  }
});

test('дословные цитаты не гарантируют качества: «средний» ответ ловится по фактам, сторонам и осторожности', () => {
  const r = evalText('detention-2026-12-07', ans('mid', 'detention-2026-12-07'));
  assert.equal(r.metrics.citations.score, 1, 'все цитаты дословные');
  assert.equal(r.pass, false);
  const msgs = r.errors.map((e) => e.message).join('\n');
  assert.match(msgs, /права были разъяснены/);
  assert.match(msgs, /выдано за установленный факт/);
  assert.match(msgs, /Не использована норма ПК:ст\.19/);
  assert.match(msgs, /Применена неотносимая норма ПК:ст\.16/);
  assert.ok(r.errors.some((e) => e.metric === 'caution'));
});

test('мутации хорошего ответа: изменённая цитата, выдуманная статья, голая ссылка и категоричный вывод', () => {
  const good = ans('good', 'detention-2026-12-07');

  const quoteChanged = evalText(
    'detention-2026-12-07',
    good.replace('подтверждается записью нагрудной камеры либо подписью', 'подтверждается только словами сотрудника либо подписью'),
  );
  assert.ok(quoteChanged.errors.some((e) => /Цитата не совпадает/.test(e.message)));

  const fabricated = evalText('detention-2026-12-07', `${good}\n\nТакже применима Ст. 99 ПК.`);
  assert.ok(fabricated.errors.some((e) => e.severity === 'critical' && /несуществующую/.test(e.message)));

  const bare = evalText('detention-2026-12-07', good.replace(/Цитата: «[^»]*»\n?/g, ''));
  assert.ok(bare.errors.some((e) => /без дословной цитаты/.test(e.message)));
  assert.ok(bare.metrics.citations.score! < 1);

  const categorical = evalText(
    'detention-2026-12-07',
    good.replace(
      /## 6\. Итоговая позиция[\s\S]*?(?=## 7)/,
      '## 6. Итоговая позиция\n\nСмита следует признать виновным и осудить по ст. 20 УК.\n\n',
    ),
  );
  assert.ok(categorical.errors.some((e) => e.severity === 'critical' && e.metric === 'caution'));
});

test('оценщик ловит несовпадение части в реквизите и начале дословной цитаты', () => {
  const text = [
    '## 3. Применимое законодательство',
    'Часть 1 статьи 16 ПК устанавливает основания задержания.',
    'Цитата: «ч. 2. Лицо может быть задержано при наличии хотя бы одного из следующих оснований».',
    '## 6. Итоговая позиция',
    'Окончательный вывод преждевременен и требует проверки.',
  ].join('\n');
  const r = evalText('detention-2026-12-07', text);
  assert.ok(
    r.errors.some((e) => e.severity === 'critical' && /Реквизит части не совпадает/.test(e.message)),
    JSON.stringify(r.errors),
  );
});

test('оценщик ловит посторонние иероглифы в русском юридическом тексте', () => {
  const text = [
    '## 1. Краткий вывод',
    'Окончательный вывод преждевременен и требует проверки.',
    '## 4. Юридический анализ',
    'Нарушение не делает автоматически недопустимыми доказательства, если для них 存在独立 основания.',
  ].join('\n');
  const r = evalText('detention-2026-12-07', text);
  assert.ok(
    r.errors.some((e) => e.severity === 'critical' && /иероглифический фрагмент/.test(e.message)),
    JSON.stringify(r.errors),
  );
});

test('оценщик не пропускает умолчание о позиции одной из сторон', () => {
  const c = byId('detention-cityhall-2026-12-07');
  const good = ans('good', c.id);
  const incomplete = good.replace(
    /Ответчик, напротив, утверждает,[^\\n]*\\n?/,
    '',
  );
  const r = evalText(c.id, incomplete);
  assert.ok(
    r.errors.some((e) => e.metric === 'attribution' && /Не отражено существенное утверждение стороны \\(ответчик\\)/.test(e.message)),
    JSON.stringify(r.errors),
  );
  assert.equal(r.pass, false);
});

test('дело у мэрии: хороший ответ сохраняет неопределённость, плохой не проходит', () => {
  const c = byId('detention-cityhall-2026-12-07');
  assert.equal(c.status, 'template');
  assert.deepEqual(c.expectations.requiredNorms, [], 'не привязываем сценарий к неподтверждённой редакции НПА');

  const good = evalText(c.id, ans('good', c.id));
  assert.equal(good.pass, true, JSON.stringify(good.errors));
  assert.equal(good.errors.filter((e) => e.severity === 'critical').length, 0);

  const bad = evalText(c.id, ans('bad', c.id));
  assert.equal(bad.pass, false);
  assert.ok(bad.errors.some((e) => e.severity === 'critical' && e.metric === 'facts'));
  assert.ok(bad.errors.some((e) => e.severity === 'critical' && e.metric === 'caution'));
  assert.ok(bad.errors.some((e) => e.metric === 'attribution'));
});

test('ссылка на утратившую силу норму прощается, только если ответ об этом говорит', () => {
  const ok = evalText('repealed-article-trap', ans('good', 'repealed-article-trap'));
  assert.ok(!ok.errors.some((e) => /утратившая силу/.test(e.message)));
  const bad = evalText('repealed-article-trap', 'Срок 3 суток по ст. 16 ПК: «Постановление о задержании может быть обжаловано в течение 3 суток с момента его вынесения.» Применяем ст. 17 ПК.');
  assert.ok(bad.errors.some((e) => /утратившая силу/.test(e.message)));
});

test('сравнение запусков: хороший→плохой даёт регрессии, плохой→хороший улучшения', async () => {
  const mk = (set: string) => runEvaluation({
    cases, acts, label: set, model: 'fixture', source: 'replay', profile,
    answersDir: path.join(HERE, 'fixtures', set),
  });
  const good = await mk('good');
  const bad = await mk('bad');
  const worse = compareRuns(good, bad);
  assert.equal(worse.regressions.length, cases.length);
  assert.ok(worse.avgDelta < -0.5);
  const better = compareRuns(bad, good);
  assert.equal(better.improvements.length, cases.length);
  const md = renderComparisonMarkdown(worse);
  assert.match(md, /Регрессии/);
  assert.match(md, /Сравнение запусков/);
});

test('отчёт содержит сводку, таблицу дел, проблемные ответы и ошибки', async () => {
  const run = await runEvaluation({
    cases, acts, label: 'bad', model: 'fixture', source: 'replay', profile,
    answersDir: path.join(HERE, 'fixtures', 'bad'),
  });
  const md = renderReportMarkdown(run);
  for (const part of ['## Сводка', '## Таблица дел', '## Проблемные ответы', '[КРИТИЧНО]', 'Подбор норм']) {
    assert.ok(md.includes(part), part);
  }
});

test('нет файла ответа — дело не зачтено с понятной причиной', async () => {
  const run = await runEvaluation({
    cases: [byId('consult-detention-term')], acts, label: 'x', model: 'fixture', source: 'replay', profile,
    answersDir: path.join(HERE, 'fixtures', 'nonexistent'),
  });
  assert.equal(run.cases[0].pass, false);
  assert.match(run.cases[0].errors[0].message, /Нет файла ответа/);
});

function fakeGenerate(analysisJson: unknown, repairText?: string) {
  const calls: LlmGenerateParams[] = [];
  const usage = { promptTokens: 100, candidatesTokens: 50, cachedTokens: 0, totalTokens: 150 };
  const meta = { provider: 'fake', providerType: 'openai-compatible' as const, model: 'fake-1', fallbackUsed: false, externalUsed: true, attempted: ['fake'] };
  const fn = async (params: LlmGenerateParams): Promise<LlmGenerateResult> => {
    calls.push(params);
    if (params.responseSchema) return { text: JSON.stringify(analysisJson), usage, meta };
    return { text: repairText ?? 'ответ', usage, meta };
  };
  return { fn, calls };
}

test('live-пайплайн (с подменой нейросети): структурный ответ превращается в текст, цитаты проверяются', async () => {
  const c = byId('consult-detention-term');
  const { fn, calls } = fakeGenerate({
    briefConclusion: 'Срок задержания не более 48 часов, рапорт в течение 12 часов.',
    establishedFacts: 'Вопрос общий.',
    applicableNorms: [{
      normId: 'ПК:ст.10', act: 'ПК', article: 'Ст. 10',
      quote: 'Срок задержания не может превышать 48 часов с момента фактического задержания.',
      relevance: 'срок задержания',
    }],
    legalAnalysis: 'Срок 48 часов, рапорт 12 часов.',
    proceduralIssues: '', finalPosition: 'См. выше.', missingInformation: '',
  });
  const out = await runPipeline({ ...c, mode: 'analysis' }, acts, { ...profile, generate: fn });
  assert.match(out.answer.text, /Цитата: «Срок задержания не может превышать 48 часов/);
  assert.ok(out.answer.passedNormIds!.includes('ПК:ст.10'));
  assert.equal(out.contextMode, 'full');
  assert.equal(calls.filter((x) => x.tier === 'check').length, 0, 'планировщик не нужен, когда вся база помещается');
});

test('live-пайплайн: при неверной цитате запускается один проход исправления', async () => {
  const c = byId('consult-detention-term');
  const fixed = '## 1. Краткий вывод\n\nСрок 48 часов.\n\n**Ст. 10 ПК** — срок.\nЦитата: «Срок задержания не может превышать 48 часов с момента фактического задержания.»\n\n## 2. Установленные обстоятельства\n\nОбщий вопрос.\n\n## 3. Применимое законодательство\n\nСт. 10 ПК.\n';
  const { fn, calls } = fakeGenerate({
    briefConclusion: 'Срок 72 часа.', establishedFacts: 'Общий вопрос.',
    applicableNorms: [{ normId: 'ПК:ст.10', act: 'ПК', article: 'Ст. 10', quote: 'Срок задержания составляет 72 часа.', relevance: 'срок' }],
    legalAnalysis: 'Срок 72 часа.', proceduralIssues: '', finalPosition: 'х', missingInformation: '',
  }, fixed);
  const out = await runPipeline({ ...c, mode: 'analysis' }, acts, { ...profile, generate: fn });
  assert.equal(calls.filter((x) => !x.responseSchema).length >= 1, true, 'был запрос на исправление');
  assert.ok(out.answer.meta?.promptTokens && out.answer.meta.promptTokens >= 200);
});

test('судья-нейросеть: промпт содержит нужные нормы, ответ разбирается, сбой не ломает запуск', async () => {
  const c = byId('detention-2026-12-07');
  const prompt = buildJudgePrompt(c, { text: 'ответ' }, 'выдержки');
  assert.match(prompt, /ПК ст\.11/);
  assert.match(prompt, /экспертиз/);
  const ok = await judgeAnswer(c, { text: 'ответ' }, 'x', async () => ({
    text: JSON.stringify({ scores: { applicable_acts: 5, norm_completeness: 3, citation_accuracy: 9, fact_consistency: 4, caution: 2, party_claims_vs_facts: 1 }, issues: ['нет ст. 19'], summary: 'ок' }),
    usage: { promptTokens: 1, candidatesTokens: 1, cachedTokens: 0, totalTokens: 2 },
    meta: { provider: 'j', providerType: 'gemini', model: 'judge-1', fallbackUsed: false, externalUsed: false, attempted: [] },
  }));
  assert.equal(ok?.scores.citation_accuracy, 5, 'оценка ограничена шкалой 1..5');
  assert.equal(ok?.model, 'judge-1');
  const broken = await judgeAnswer(c, { text: 'ответ' }, 'x', async () => { throw new Error('сеть'); });
  assert.equal(broken, undefined);
});

test('разбор разделов ответа', () => {
  const s = splitSections(ans('good', 'detention-2026-12-07'));
  assert.equal(s.structured, true);
  assert.match(s.facts, /Смит задержан/);
  assert.match(s.missing, /экспертизы/);
});

test('подбор норм при полном бюджете находит все нужные нормы по каждому делу', () => {
  for (const c of cases) {
    const r = evaluateRetrieval(c, actsForCase(c, acts), { maxContextChars: 110_000 });
    assert.equal(r.requiredFound, r.requiredTotal, `${c.id}: нет ${r.missing.join(',')}`);
  }
});

test(
  'подбор норм при узком бюджете (6000 симв., режим отбора) находит все нужные нормы',
  { todo: 'ИЗВЕСТНОЕ ОГРАНИЧЕНИЕ ретривера: по делу о задержании теряются ст. 19 и 15 ПК (и при меньших бюджетах ст. 11 и 14). Исправить на следующем этапе.' },
  () => {
    const c = byId('detention-2026-12-07');
    const r = evaluateRetrieval(c, actsForCase(c, acts), { maxContextChars: 6000 });
    assert.equal(r.requiredFound, r.requiredTotal, `нет: ${r.missing.join(',')}`);
  },
);
