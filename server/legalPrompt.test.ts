import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAnalyzeUserPrompt, buildSystemInstruction, formatElementCheckMarkdown, formatNormMarkdown } from './legalPrompt';

test('buildSystemInstruction enforces San Andreas Orlando scope and bans RF legal grounding', () => {
  const prompt = buildSystemInstruction('analysis');
  assert.match(prompt, /Majestic Role Play, сервер Orlando/);
  assert.match(prompt, /\[ПРОВЕРИТЬ ПО ИГРОВОМУ ЗАКОНОДАТЕЛЬСТВУ\]/);
  assert.match(prompt, /Не применяй законы РФ/);
  assert.match(prompt, /стоит отметить/);
});

test('buildSystemInstruction switches instructions for judicial document drafting and consultation', () => {
  const docPrompt = buildSystemInstruction('document', 'Постановление Верховного суда');
  assert.match(docPrompt, /Вид: Постановление Верховного суда/);
  assert.match(docPrompt, /без OOC-комментариев/);

  const consultPrompt = buildSystemInstruction('consultation');
  assert.match(consultPrompt, /КОНСУЛЬТАЦИЯ И АУДИТ ДОКУМЕНТА/);
});

test('buildSystemInstruction injects custom TZ in replace and append modes', () => {
  const replacePrompt = buildSystemInstruction('analysis', '', {
    mode: 'custom_replace',
    title: 'Регламент Апелляции v2',
    content: 'Всегда начинать ответ со сводки процессуальных сроков.',
  });
  assert.match(replacePrompt, /ПОЛЬЗОВАТЕЛЬСКИЙ РЕГЛАМЕНТ \(ТЗ: Регламент Апелляции v2\)/);
  assert.match(replacePrompt, /Всегда начинать ответ со сводки процессуальных сроков\./);
  assert.doesNotMatch(replacePrompt, /I\. ИСТОЧНИКИ ПРАВА И ЗАПРЕТ НА ВЫМЫСЕЛ:/);

  const appendPrompt = buildSystemInstruction('analysis', '', {
    mode: 'custom_append',
    title: 'Доп. правила',
    content: 'Проверять полномочия прокурора отдельно.',
  });
  assert.match(appendPrompt, /I\. ИСТОЧНИКИ ПРАВА И ЗАПРЕТ НА ВЫМЫСЕЛ:/);
  assert.match(appendPrompt, /ДОПОЛНИТЕЛЬНЫЕ ТРЕБОВАНИЯ ТЗ \(Доп\. правила\)/);
  assert.match(appendPrompt, /Проверять полномочия прокурора отдельно\./);
});

test('buildAnalyzeUserPrompt combines legislation context with case query', () => {
  const userPrompt = buildAnalyzeUserPrompt({
    legalContextText: '=== РЕЕСТР ===\nУК SA',
    userQuery: 'Истец обжалует штраф.',
    extraNotes: 'Приложена квитанция.',
  });
  assert.match(userPrompt, /=== РЕЕСТР ===/);
  assert.match(userPrompt, /Истец обжалует штраф\./);
  assert.match(userPrompt, /Приложена квитанция\./);
});

test('системная инструкция всех режимов содержит протокол цитирования, даже при замене регламента', () => {
  for (const mode of ['analysis', 'document', 'consultation'] as const) {
    const base = buildSystemInstruction(mode);
    assert.match(base, /ПРОТОКОЛ РАБОТЫ С НОРМАМИ/);
    assert.match(base, /ДОСЛОВНАЯ цитата/);
  }
  const replaced = buildSystemInstruction('analysis', undefined, {
    mode: 'custom_replace',
    title: 'Свой регламент',
    content: 'Пиши кратко.',
  });
  assert.match(replaced, /ПРОТОКОЛ РАБОТЫ С НОРМАМИ/);
});

test('пользовательский промпт напоминает перечитать блоки норм после данных', () => {
  const p = buildAnalyzeUserPrompt({ legalContextText: 'БАЗА', userQuery: 'Вопрос.' });
  assert.ok(p.indexOf('БАЗА') < p.indexOf('Вопрос.'));
  assert.ok(p.indexOf('Вопрос.') < p.indexOf('ПЕРЕД ОТВЕТОМ'));
});


test('legal response style prefers paragraphs and avoids decorative bullet markers', () => {
  const prompt = buildSystemInstruction('analysis');
  assert.match(prompt, /НЕ используй маркированные списки/);
  assert.match(prompt, /Основной формат — полноценные абзацы/);
  const norm = formatNormMarkdown({
    normId: 'ПК SA:ст.12',
    act: 'ПК SA',
    article: '12',
    quote: 'Текст нормы.',
    relevance: 'Применимо к делу.',
  });
  const element = formatElementCheckMarkdown({
    normId: 'ПК SA:ст.12',
    element: 'Полномочие',
    fact: 'Подтверждено материалами',
    status: 'выполнено',
  });
  assert.doesNotMatch(norm, /^[-•]/);
  assert.doesNotMatch(element, /^[-•]/);
  assert.match(norm, /Цитата:/);
});


test('analysis instructions require calibrated conclusions and distinguish missing evidence from contrary proof', () => {
  const prompt = buildSystemInstruction('analysis');
  assert.match(prompt, /Не делай категоричный вывод/);
  assert.match(prompt, /Отсутствие документа, видеозаписи или иного доказательства само по себе не доказывает противоположное событие/);
  assert.match(prompt, /каждое спорное обстоятельство атрибутируй стороне или источнику/i);
  assert.match(prompt, /норма → её юридические условия → подтверждающий\/опровергающий факт/);
});

test('structured analysis JSON from an external provider converts to user-facing Markdown', async () => {
  const { formatStructuredAnalysisToMarkdown } = await import('./legalPrompt');
  const raw = JSON.stringify({
    briefConclusion: 'Нужна дополнительная проверка.',
    establishedFacts: 'Установлено только наличие заявления стороны.',
    applicableNorms: [{
      normId: 'ПК SA:ст.12',
      act: 'ПК SA',
      article: '12',
      quote: 'Дословный текст нормы',
      relevance: 'Определяет допустимость сведений.',
    }],
    elementChecks: [{
      normId: 'ПК SA:ст.12',
      element: 'Соблюдение процедуры',
      fact: 'Материала о разъяснении прав нет',
      status: 'недостаточно данных',
    }],
    legalAnalysis: 'Окончательный вывод пока невозможен.',
    proceduralIssues: 'Необходимо проверить запись.',
    finalPosition: 'Запросить первичные материалы.',
    missingInformation: 'Видеозапись и протокол.',
  });
  const markdown = formatStructuredAnalysisToMarkdown(raw);
  assert.ok(markdown);
  assert.match(markdown, /Краткий вывод/);
  assert.match(markdown, /ПК SA/);
  assert.doesNotMatch(markdown, /^\s*\{/);
});
