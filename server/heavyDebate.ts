import { generateWithRouter } from './llm';
import type { LlmGenerateParams, LlmGenerateResult } from './llm/types';
import {
  DEBATE_ROUNDS_HEADING,
  DEBATE_ROUNDS_MARKER,
} from '../src/utils/debateFormat';

export interface HeavyStageRecord {
  name: string;
  result: LlmGenerateResult;
}

export interface HeavyProgressEvent {
  step: number;
  totalSteps: number;
  label: string;
}

export type HeavyStageRunner = (stage: {
  name: string;
  system: string;
  prompt: string;
}) => Promise<LlmGenerateResult>;

export interface RunHeavyModeOptions {
  baseSystem: string;
  commonCase: string;
  externalDraft?: string;
  allowExternal: boolean;
  debateMode?: boolean;
  signal?: AbortSignal;
  onProgress?: (event: HeavyProgressEvent) => void;
  onStageComplete?: (stage: HeavyStageRecord) => void;
  runStage?: HeavyStageRunner;
  /**
   * Проверка ссылок на нормы в тексте стороны кодом. Возвращает короткую сводку проблем (или пустую строку).
   * Сводка передаётся судье, чтобы он не опирался на неподтверждённые нормы.
   */
  summarizeCitationProblems?: (text: string) => string;
}

export interface HeavyModeOrchestrationResult {
  text: string;
  stages: HeavyStageRecord[];
  finalJudgeResult: LlmGenerateResult;
}

const DEFAULT_STAGE_PROFILE: Pick<
  LlmGenerateParams,
  'thinking' | 'maxOutputTokens' | 'temperature' | 'tier'
> = {
  thinking: 'HIGH',
  maxOutputTokens: 6500,
  temperature: 0.2,
  tier: 'main',
};

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Генерация остановлена пользователем.', 'AbortError');
  }
}

function clipStageText(text: string, maxChars: number = 14_000): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars)}\n\n[...фрагмент сокращён для соблюдения лимита контекста...]`;
}

export async function runHeavyModeOrchestration(
  options: RunHeavyModeOptions,
): Promise<HeavyModeOrchestrationResult> {
  const {
    baseSystem,
    commonCase,
    externalDraft = '',
    allowExternal,
    debateMode = false,
    signal,
    onProgress,
    onStageComplete,
    summarizeCitationProblems,
  } = options;

  const citationReport = (label: string, text: string): string => {
    if (!summarizeCitationProblems) return '';
    const summary = summarizeCitationProblems(text).trim();
    return summary
      ? `ПРОВЕРКА ССЫЛОК (${label}) КОДОМ ПО БАЗЕ: следующие ссылки НЕ подтверждены текстом статей. Пометь их UNVERIFIED_SOURCE. Это само по себе НЕ доказывает ложность тезиса стороны и НЕ означает автоматическую правоту оппонента. Не используй непроверенную цитату как установленный текст нормы: запроси добор источника либо сформулируй вывод условно. Не признавай автоматически правоту другой стороны:\n${summary}`
      : `ПРОВЕРКА ССЫЛОК (${label}) КОДОМ ПО БАЗЕ: замечаний нет.`;
  };

  const baseRunner: HeavyStageRunner =
    options.runStage ||
    ((stage) =>
      generateWithRouter({
        system: stage.system,
        prompt: stage.prompt,
        thinking: DEFAULT_STAGE_PROFILE.thinking,
        maxOutputTokens: DEFAULT_STAGE_PROFILE.maxOutputTokens,
        temperature: DEFAULT_STAGE_PROFILE.temperature,
        tier: DEFAULT_STAGE_PROFILE.tier,
        allowExternal,
      }));

  const stagesCompleted: HeavyStageRecord[] = [];
  const runAndRecordStage: HeavyStageRunner = async (stage) => {
    const result = await baseRunner(stage);
    const record: HeavyStageRecord = { name: stage.name, result };
    stagesCompleted.push(record);
    onStageComplete?.(record);
    return result;
  };

  const prosecutorBaseSystem = `${baseSystem}\n\nРОЛЬ: ИСТЕЦ. Независимо оцени материалы с позиции истца и обоснованности заявленных требований. Выдели обстоятельства, подтверждающие исковые требования, допустимость доказательств, применимые нормы, слабые места позиции истца и то, что ещё требуется доказать. Не утверждай недоказанное как факт. Не имитируй позицию ответчика.`;
  const defenseBaseSystem = `${baseSystem}\n\nРОЛЬ: ОТВЕТЧИК. Ты представляешь позицию ответчика. Ищи обстоятельства, опровергающие исковые требования, противоречия, пробелы, нарушения процедуры, вопросы допустимости и достаточности доказательств. Не соглашайся автоматически с требованиями истца. Не выдумывай факты и нормы.`;
  const judgeBaseSystem = `${baseSystem}\n\nРОЛЬ: НЕЗАВИСИМЫЙ СУДЬЯ. Не поддерживай автоматически ни одну сторону. Сопоставь доводы с материалами и нормативным контекстом, укажи какие обстоятельства установлены, какие не доказаны, оцени процессуальные вопросы и сформулируй мотивированный вывод. Если данных недостаточно, прямо укажи это.`;

  if (!debateMode) {
    throwIfAborted(signal);
    onProgress?.({
      step: 1,
      totalSteps: 2,
      label: 'Этап 1/2: независимые позиции истца и ответчика...',
    });

    const [prosecutor, defense] = await Promise.all([
      runAndRecordStage({
        name: 'Истец',
        system: prosecutorBaseSystem,
        prompt: `${commonCase}\n\nПодготовь самостоятельную мотивированную позицию истца.`,
      }),
      runAndRecordStage({
        name: 'Ответчик',
        system: defenseBaseSystem,
        // Intentionally excludes the prosecutor stage output.
        prompt: `${commonCase}\n\nПодготовь самостоятельную позицию ответчика. Тебе не передаётся и не должна быть известна позиция истца.`,
      }),
    ]);

    throwIfAborted(signal);
    onProgress?.({
      step: 2,
      totalSteps: 2,
      label: 'Этап 2/2: итоговая независимая оценка судьи...',
    });

    const judge = await runAndRecordStage({
      name: 'Судья',
      system: judgeBaseSystem,
      prompt: [
        commonCase,
        `ПОЗИЦИЯ ИСТЦА:\n${prosecutor.text}`,
        `ПОЗИЦИЯ ОТВЕТЧИКА:\n${defense.text}`,
        citationReport('истец', prosecutor.text),
        citationReport('ответчик', defense.text),
        externalDraft
          ? `ДОПОЛНИТЕЛЬНЫЙ ПРОЕКТ/МАТЕРИАЛ ДРУГОЙ МОДЕЛИ (проверь критически, не считай достоверным):\n${externalDraft}`
          : '',
        'Подготовь итоговую независимую судебную оценку с мотивировкой и выводом. Каждую применённую норму цитируй дословно из блоков [НОРМА …].',
      ]
        .filter(Boolean)
        .join('\n\n'),
    });

    const text = [
      '# Позиция истца\n\n' + prosecutor.text.trim(),
      '# Позиция ответчика\n\n' + defense.text.trim(),
      '# Итоговая оценка судьи\n\n' + judge.text.trim(),
    ].join('\n\n---\n\n');

    return {
      text,
      stages: stagesCompleted,
      finalJudgeResult: judge,
    };
  }

  // Debate mode ("Режим прений сторон"): 3 steps per party (2 exchange cycles + closing) + 2 Judge steps.
  const totalSteps = 5;

  throwIfAborted(signal);
  onProgress?.({
    step: 1,
    totalSteps,
    label: 'Раунд 1/3: независимые стартовые позиции сторон...',
  });

  const [prosecutor1, defense1] = await Promise.all([
    runAndRecordStage({
      name: 'Истец (раунд 1)',
      system: prosecutorBaseSystem,
      prompt: `${commonCase}\n\nРАУНД 1 (СТАРТОВАЯ ПОЗИЦИЯ). Подготовь самостоятельную первичную позицию истца строго по фабуле и нормативному контексту. Позиция ответчика тебе ещё неизвестна.`,
    }),
    runAndRecordStage({
      name: 'Ответчик (раунд 1)',
      system: defenseBaseSystem,
      prompt: `${commonCase}\n\nРАУНД 1 (СТАРТОВАЯ ПОЗИЦИЯ). Подготовь самостоятельную первичную позицию ответчика строго по фабуле и нормативному контексту. Позиция истца тебе ещё неизвестна.`,
    }),
  ]);

  throwIfAborted(signal);
  onProgress?.({
    step: 2,
    totalSteps,
    label: 'Раунд 2/3: первый обмен позициями и возражения сторон...',
  });

  const [prosecutor2, defense2] = await Promise.all([
    runAndRecordStage({
      name: 'Истец (раунд 2)',
      system: prosecutorBaseSystem,
      prompt: [
        commonCase,
        `ТВОЯ СТАРТОВАЯ ПОЗИЦИЯ (РАУНД 1):\n${clipStageText(prosecutor1.text, 10_000)}`,
        `ПОЗИЦИЯ ОТВЕТЧИКА (РАУНД 1):\n${clipStageText(defense1.text, 12_000)}`,
        'РАУНД 2 (ПЕРВЫЙ ЦИКЛ ОБМЕНА). Проанализируй доводы ответчика по существу: опровергни несостоятельные аргументы со ссылками на НПА, ответь на процессуальные возражения, прямо признай, если какой-то элемент исковых требований требует доп. доказывания, и скорректируй позицию истца.',
      ].join('\n\n'),
    }),
    runAndRecordStage({
      name: 'Ответчик (раунд 2)',
      system: defenseBaseSystem,
      prompt: [
        commonCase,
        `ТВОЯ СТАРТОВАЯ ПОЗИЦИЯ (РАУНД 1):\n${clipStageText(defense1.text, 10_000)}`,
        `ПОЗИЦИЯ ИСТЦА (РАУНД 1):\n${clipStageText(prosecutor1.text, 12_000)}`,
        'РАУНД 2 (ПЕРВЫЙ ЦИКЛ ОБМЕНА). Проанализируй доводы истца по существу: разбери каждый пункт исковых требований, выяви противоречия с материалами и нормами права, укажи на недопустимость или недостаточность доказательств и укрепи линию ответчика.',
      ].join('\n\n'),
    }),
  ]);

  throwIfAborted(signal);
  onProgress?.({
    step: 3,
    totalSteps,
    label: 'Раунд 3/3: второй обмен и финальные заключения сторон...',
  });

  const [prosecutor3, defense3] = await Promise.all([
    runAndRecordStage({
      name: 'Истец (раунд 3 — финал)',
      system: prosecutorBaseSystem,
      prompt: [
        commonCase,
        `ТВОЯ ПРЕДЫДУЩАЯ ПОЗИЦИЯ (РАУНД 2):\n${clipStageText(prosecutor2.text, 10_000)}`,
        `ВОЗРАЖЕНИЯ ОТВЕТЧИКА ПОСЛЕ ОБМЕНА (РАУНД 2):\n${clipStageText(defense2.text, 12_000)}`,
        'РАУНД 3 (ВТОРОЙ ЦИКЛ ОБМЕНА И ФИНАЛЬНОЕ ЗАКЛЮЧЕНИЕ ДЛЯ СУДА). Проанализируй обновлённые возражения ответчика и сформируй окончательное, цельное заключение истца для суда: чёткие тезисы исковых требований, оценка оставшихся доводов ответчика, применимые нормы по иерархии НПА и итоговые требования.',
      ].join('\n\n'),
    }),
    runAndRecordStage({
      name: 'Ответчик (раунд 3 — финал)',
      system: defenseBaseSystem,
      prompt: [
        commonCase,
        `ТВОЯ ПРЕДЫДУЩАЯ ПОЗИЦИЯ (РАУНД 2):\n${clipStageText(defense2.text, 10_000)}`,
        `ВОЗРАЖЕНИЯ ИСТЦА ПОСЛЕ ОБМЕНА (РАУНД 2):\n${clipStageText(prosecutor2.text, 12_000)}`,
        'РАУНД 3 (ВТОРОЙ ЦИКЛ ОБМЕНА И ФИНАЛЬНОЕ ЗАКЛЮЧЕНИЕ ДЛЯ СУДА). Проанализируй обновлённые доводы истца и сформируй окончательное, цельное заключение ответчика для суда: ключевые контраргументы, неустранённые сомнения, процессуальные нарушения и итоговая просительная позиция.',
      ].join('\n\n'),
    }),
  ]);

  throwIfAborted(signal);
  onProgress?.({
    step: 4,
    totalSteps,
    label: 'Судья (шаг 1/2): тезисный разбор позиций и черновик оценки...',
  });

  const judge1 = await runAndRecordStage({
    name: 'Судья (шаг 1 — тезисный разбор)',
    system: judgeBaseSystem,
    prompt: [
      commonCase,
      `ФИНАЛЬНОЕ ЗАКЛЮЧЕНИЕ ИСТЦА (РАУНД 3):\n${clipStageText(prosecutor3.text, 12_000)}`,
      `ФИНАЛЬНОЕ ЗАКЛЮЧЕНИЕ ОТВЕТЧИКА (РАУНД 3):\n${clipStageText(defense3.text, 12_000)}`,
      citationReport('истец', prosecutor3.text),
      citationReport('ответчик', defense3.text),
      citationReport('истец', prosecutor3.text),
      citationReport('ответчик', defense3.text),
      `КОНСПЕКТ РАННИХ РАУНДОВ ПРЕНИЙ (РАУНД 1 И 2 — ДЛЯ ОЦЕНКИ ЭВОЛЮЦИИ ДОВОДОВ):\nИстец (раунд 1): ${clipStageText(prosecutor1.text, 2500)}\nОтветчик (раунд 1): ${clipStageText(defense1.text, 2500)}\nИстец (раунд 2): ${clipStageText(prosecutor2.text, 2500)}\nОтветчик (раунд 2): ${clipStageText(defense2.text, 2500)}`,
      externalDraft
        ? `ДОПОЛНИТЕЛЬНЫЙ ПРОЕКТ/МАТЕРИАЛ ДРУГОЙ МОДЕЛИ (проверь критически, не считай достоверным):\n${externalDraft}`
        : '',
      'ШАГ 1 СУДЬИ — ТЕЗИСНЫЙ РАЗБОР И ЧЕРНОВИК ОЦЕНКИ. Разбери финальные заключения истца и ответчика строго тезис за тезисом: по каждому существенному тезису укажи, чем он подтверждается или опровергается в фабуле и нормах права, какие доводы стороны сняли или не смогли отстоять за 2 цикла прений, и сформируй мотивированный черновик судебного решения.',
    ]
      .filter(Boolean)
      .join('\n\n'),
  });

  throwIfAborted(signal);
  onProgress?.({
    step: 5,
    totalSteps,
    label: 'Судья (шаг 2/2): самопроверка по НПА и итоговое решение...',
  });

  const judge2 = await runAndRecordStage({
    name: 'Судья (шаг 2 — самопроверка и финал)',
    system: judgeBaseSystem,
    prompt: [
      commonCase,
      `ФИНАЛЬНОЕ ЗАКЛЮЧЕНИЕ ИСТЦА (РАУНД 3):\n${clipStageText(prosecutor3.text, 10_000)}`,
      `ФИНАЛЬНОЕ ЗАКЛЮЧЕНИЕ ОТВЕТЧИКА (РАУНД 3):\n${clipStageText(defense3.text, 10_000)}`,
      citationReport('истец', prosecutor3.text),
      citationReport('ответчик', defense3.text),
      citationReport('истец', prosecutor3.text),
      citationReport('ответчик', defense3.text),
      `ЧЕРНОВИК ТЕЗИСНОГО РАЗБОРА СУДЬИ (ШАГ 1):\n${clipStageText(judge1.text, 14_000)}`,
      'ШАГ 2 СУДЬИ — САМОПРОВЕРКА И РАЗВЁРНУТОЕ ИТОГОВОЕ РЕШЕНИЕ.\n1. Проверь свой черновик (Шаг 1) критически: не упущен ли ни один важный тезис истца или ответчика; каждая ли ссылка на статью, часть или пункт точно соответствует Единому контексту НПА и иерархии актов; нет ли домысливания недоказанных обстоятельств или перекоса в пользу одной стороны.\n2. Сформируй окончательное, развёрнутое и самостоятельное судебное заключение: тезисный разбор доводов обеих сторон, короткий блок «Итоги самопроверки судьи» (что подтверждено или скорректировано после проверки), правовую мотивировку и чёткий итоговый вывод.',
    ].join('\n\n'),
  });

  const mainSection = [
    '# Финальная позиция истца\n\n' + prosecutor3.text.trim(),
    '# Финальная позиция ответчика\n\n' + defense3.text.trim(),
    '# Итоговая оценка судьи\n\n' + judge2.text.trim(),
  ].join('\n\n---\n\n');

  const roundsSection = [
    DEBATE_ROUNDS_MARKER,
    '',
    DEBATE_ROUNDS_HEADING,
    '',
    '## Раунд 1 — Исходные независимые позиции',
    '',
    '### Истец (раунд 1)',
    '',
    prosecutor1.text.trim(),
    '',
    '### Ответчик (раунд 1)',
    '',
    defense1.text.trim(),
    '',
    '---',
    '',
    '## Раунд 2 — Первый обмен и перекрёстные возражения',
    '',
    '### Истец (раунд 2)',
    '',
    prosecutor2.text.trim(),
    '',
    '### Ответчик (раунд 2)',
    '',
    defense2.text.trim(),
    '',
    '---',
    '',
    '## Судья — Тезисный разбор и черновик до самопроверки (шаг 1)',
    '',
    judge1.text.trim(),
  ].join('\n');

  return {
    text: `${mainSection}\n\n---\n\n${roundsSection}`,
    stages: stagesCompleted,
    finalJudgeResult: judge2,
  };
}
