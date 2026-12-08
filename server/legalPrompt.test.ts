import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAnalyzeUserPrompt, buildSystemInstruction } from './legalPrompt';

test('buildSystemInstruction enforces San Andreas Orlando scope and bans RF legal grounding', () => {
  const prompt = buildSystemInstruction('analysis');
  assert.match(prompt, /Majestic Role Play, сервер Orlando/);
  assert.match(prompt, /\[ПРОВЕРИТЬ ПО ИГРОВОМУ ЗАКОНОДАТЕЛЬСТВУ\]/);
  assert.match(prompt, /Запрещено использовать Конституцию РФ/);
  assert.match(prompt, /стоит отметить, что/);
});

test('buildSystemInstruction switches instructions for judicial document drafting and consultation', () => {
  const docPrompt = buildSystemInstruction('document', 'Постановление Верховного суда');
  assert.match(docPrompt, /Заявленный вид документа: Постановление Верховного суда/);
  assert.match(docPrompt, /ЗАПРЕЩЕНЫ OOC-комментарии/);

  const consultPrompt = buildSystemInstruction('consultation');
  assert.match(consultPrompt, /КОНСУЛЬТАЦИЯ ПО ТЕКСТУ/);
});

test('buildSystemInstruction injects custom TZ in replace and append modes', () => {
  const replacePrompt = buildSystemInstruction('analysis', '', {
    mode: 'custom_replace',
    title: 'Регламент Апелляции v2',
    content: 'Всегда начинать ответ со сводки процессуальных сроков.',
  });
  assert.match(replacePrompt, /ПОЛЬЗОВАТЕЛЬСКИЙ РЕГЛАМЕНТ \(ТЗ: Регламент Апелляции v2\)/);
  assert.match(replacePrompt, /Всегда начинать ответ со сводки процессуальных сроков\./);
  assert.doesNotMatch(replacePrompt, /I\. ИСТОЧНИКИ ПРАВА:/);

  const appendPrompt = buildSystemInstruction('analysis', '', {
    mode: 'custom_append',
    title: 'Доп. правила',
    content: 'Проверять полномочия прокурора отдельно.',
  });
  assert.match(appendPrompt, /I\. ИСТОЧНИКИ ПРАВА:/);
  assert.match(appendPrompt, /ДОПОЛНИТЕЛЬНЫЕ ТРЕБОВАНИЯ ПОЛЬЗОВАТЕЛЬСКОГО ТЗ \(Доп\. правила\)/);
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
