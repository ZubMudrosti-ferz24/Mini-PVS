import test from 'node:test';
import assert from 'node:assert/strict';
import { runHeavyModeOrchestration } from './heavyDebate';
import { DEBATE_ROUNDS_MARKER, splitDebateOutput } from '../src/utils/debateFormat';
import type { LlmGenerateResult } from './llm/types';

function makeMockResult(text: string): LlmGenerateResult {
  return {
    text,
    usage: {
      promptTokens: 100,
      candidatesTokens: 50,
      cachedTokens: 0,
      totalTokens: 150,
    },
    meta: {
      provider: 'Gemini',
      providerType: 'gemini',
      model: 'gemini-3.5-flash-lite',
      fallbackUsed: false,
      externalUsed: false,
      attempted: ['Gemini:gemini-3.5-flash-lite'],
    },
  };
}

test('standard heavy mode runs 3 stages with isolated Round 1 defense', async () => {
  const seenPrompts: Array<{ name: string; prompt: string }> = [];
  const progressEvents: Array<{ step: number; totalSteps: number; label: string }> = [];

  const result = await runHeavyModeOrchestration({
    baseSystem: 'SYSTEM',
    commonCase: 'ФАБУЛА',
    allowExternal: false,
    debateMode: false,
    onProgress: (ev) => progressEvents.push(ev),
    runStage: async (stage) => {
      seenPrompts.push({ name: stage.name, prompt: stage.prompt });
      return makeMockResult(`Ответ:${stage.name}`);
    },
  });

  assert.equal(result.stages.length, 3);
  assert.equal(progressEvents.length, 2);
  const defenseCall = seenPrompts.find((s) => s.name === 'Ответчик');
  assert.ok(defenseCall);
  assert.equal(defenseCall.prompt.includes('Ответ:Истец'), false);

  const split = splitDebateOutput(result.text);
  assert.equal(split.roundsContent, null);
  assert.ok(split.mainContent.includes('# Итоговая оценка судьи'));
});

test('debate mode ("Режим прений сторон") runs 3 party rounds + 2 judge steps with symmetric cross-exchange', async () => {
  const seenPrompts = new Map<string, string>();
  const progressEvents: Array<{ step: number; totalSteps: number; label: string }> = [];
  const completedNames: string[] = [];

  const result = await runHeavyModeOrchestration({
    baseSystem: 'SYSTEM',
    commonCase: 'ФАБУЛА',
    externalDraft: 'ВНЕШНИЙ_ПРОЕКТ',
    allowExternal: true,
    debateMode: true,
    summarizeCitationProblems: (text) => text.includes('Истец') ? 'ПРОБЛЕМЫ ИСТЦА' : 'ПРОБЛЕМЫ ОТВЕТЧИКА',
    onProgress: (ev) => progressEvents.push(ev),
    onStageComplete: (stage) => completedNames.push(stage.name),
    runStage: async (stage) => {
      seenPrompts.set(stage.name, stage.prompt);
      return makeMockResult(`Текст_${stage.name}`);
    },
  });

  assert.equal(result.stages.length, 8);
  assert.equal(completedNames.length, 8);
  assert.equal(progressEvents.length, 5);
  assert.equal(progressEvents[0].totalSteps, 5);

  // Round 1 isolation
  assert.equal(seenPrompts.get('Ответчик (раунд 1)')?.includes('Текст_Истец (раунд 1)'), false);
  assert.equal(seenPrompts.get('Истец (раунд 1)')?.includes('Текст_Ответчик (раунд 1)'), false);

  // Round 2 symmetric cross-exchange (cycle 1)
  assert.ok(seenPrompts.get('Истец (раунд 2)')?.includes('Текст_Ответчик (раунд 1)'));
  assert.ok(seenPrompts.get('Ответчик (раунд 2)')?.includes('Текст_Истец (раунд 1)'));
  assert.equal(seenPrompts.get('Ответчик (раунд 2)')?.includes('Текст_Истец (раунд 2)'), false);

  // Round 3 symmetric cross-exchange & final statements (cycle 2)
  assert.ok(seenPrompts.get('Истец (раунд 3 — финал)')?.includes('Текст_Ответчик (раунд 2)'));
  assert.ok(seenPrompts.get('Ответчик (раунд 3 — финал)')?.includes('Текст_Истец (раунд 2)'));

  // Judge 2-step flow: thesis breakdown draft -> self-check & expanded final decision
  assert.ok(seenPrompts.get('Судья (шаг 1 — тезисный разбор)')?.includes('Текст_Истец (раунд 3 — финал)'));
  assert.ok(seenPrompts.get('Судья (шаг 1 — тезисный разбор)')?.includes('Текст_Ответчик (раунд 3 — финал)'));
  assert.ok(seenPrompts.get('Судья (шаг 1 — тезисный разбор)')?.includes('ВНЕШНИЙ_ПРОЕКТ'));
  assert.match(seenPrompts.get('Судья (шаг 1 — тезисный разбор)') || '', /ПРОВЕРКА ССЫЛОК \(истец\)/);
  assert.match(seenPrompts.get('Судья (шаг 1 — тезисный разбор)') || '', /ПРОВЕРКА ССЫЛОК \(ответчик\)/);
  assert.match(seenPrompts.get('Судья (шаг 2 — самопроверка и финал)') || '', /ПРОВЕРКА ССЫЛОК \(истец\)/);
  assert.ok(seenPrompts.get('Судья (шаг 2 — самопроверка и финал)')?.includes('Текст_Судья (шаг 1 — тезисный разбор)'));

  // Output splits into final top + rounds below
  assert.ok(result.text.includes(DEBATE_ROUNDS_MARKER));
  const split = splitDebateOutput(result.text);
  assert.ok(split.mainContent.includes('# Финальная позиция истца'));
  assert.ok(split.mainContent.includes('Текст_Истец (раунд 3 — финал)'));
  assert.ok(split.mainContent.includes('Текст_Судья (шаг 2 — самопроверка и финал)'));
  assert.equal(split.mainContent.includes('Текст_Истец (раунд 1)'), false);

  assert.ok(split.roundsContent?.includes('Текст_Истец (раунд 1)'));
  assert.ok(split.roundsContent?.includes('Текст_Ответчик (раунд 2)'));
  assert.ok(split.roundsContent?.includes('Текст_Судья (шаг 1 — тезисный разбор)'));
});

test('debate mode respects AbortSignal between rounds and records completed stages', async () => {
  const controller = new AbortController();
  const completedNames: string[] = [];

  await assert.rejects(
    () =>
      runHeavyModeOrchestration({
        baseSystem: 'SYSTEM',
        commonCase: 'ФАБУЛА',
        allowExternal: false,
        debateMode: true,
        signal: controller.signal,
        onStageComplete: (stage) => {
          completedNames.push(stage.name);
          if (completedNames.length >= 2) {
            controller.abort();
          }
        },
        runStage: async (stage) => makeMockResult(`Текст_${stage.name}`),
      }),
    (err: unknown) => err instanceof DOMException && err.name === 'AbortError',
  );

  // Round 1 finished (2 stages), Round 2 did not start
  assert.equal(completedNames.length, 2);
});

test('судья получает сводку непроверенных ссылок сторон', async () => {
  const prompts: Record<string, string> = {};
  const runStage = async (stage: { name: string; system: string; prompt: string }) => {
    prompts[stage.name] = stage.prompt;
    return {
      text: stage.name === 'Истец' ? 'Ст. 999 ПК SA нарушена' : 'Текст стороны',
      usage: { promptTokens: 1, candidatesTokens: 1, cachedTokens: 0, totalTokens: 2 },
      meta: { provider: 'p', providerType: 'gemini', model: 'm', fallbackUsed: false, externalUsed: false },
    } as never;
  };
  await runHeavyModeOrchestration({
    baseSystem: 'sys',
    commonCase: 'дело',
    allowExternal: false,
    runStage,
    summarizeCitationProblems: (text) => (text.includes('999') ? '1. ст. 999 ПК SA: Такой статьи нет в загруженной базе.' : ''),
  });
  assert.match(prompts['Судья'], /ПРОВЕРКА ССЫЛОК \(истец\)[\s\S]*ст\. 999 ПК SA/);
  assert.match(prompts['Судья'], /ПРОВЕРКА ССЫЛОК \(ответчик\) КОДОМ ПО БАЗЕ: замечаний нет/);
  assert.doesNotMatch(prompts['Истец'], /ПРОВЕРКА ССЫЛОК/);
});


test('debate judge treats unresolved citations as UNVERIFIED_SOURCE, not as refuted arguments', async () => {
  const prompts: Record<string, string> = {};
  await runHeavyModeOrchestration({
    baseSystem: 'SYSTEM',
    commonCase: 'ФАБУЛА',
    allowExternal: false,
    debateMode: true,
    summarizeCitationProblems: () => 'ст. 999 ПК SA: статья не найдена в переданном контексте',
    runStage: async (stage) => {
      prompts[stage.name] = stage.prompt;
      return makeMockResult(\`Ответ:\${stage.name}\`);
    },
  });

  for (const judgeName of ['Судья (шаг 1 — тезисный разбор)', 'Судья (шаг 2 — самопроверка и финал)']) {
    assert.match(prompts[judgeName] || '', /UNVERIFIED_SOURCE/);
    assert.match(prompts[judgeName] || '', /НЕ доказывает ложность тезиса/);
    assert.doesNotMatch(prompts[judgeName] || '', /отклоняешь их и почему/);
  }
});
