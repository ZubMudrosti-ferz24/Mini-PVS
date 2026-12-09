import type { AnalysisMode, UsageStatusLevel } from '../types/legal';

export const DEFAULT_MODEL_WINDOW_TOKENS = 1_000_000;

export function formatCompactTokens(value: number): string {
  const num = Math.max(0, Math.round(value));
  if (num >= 1_000_000) {
    const m = num / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (num >= 1_000) {
    const k = num / 1_000;
    return `${k >= 100 ? Math.round(k) : Number(k.toFixed(1).toString())}k`;
  }
  return String(num);
}

export function getUsageStatusMeta(
  percent: number,
  quotaHit: boolean,
): {
  level: UsageStatusLevel;
  label: string;
  description: string;
} {
  if (quotaHit) {
    return {
      level: 'stop',
      label: 'Стоп',
      description: 'Недавно получена ошибка 429 от Google (дневной или минутный лимит достигнут).',
    };
  }
  if (percent >= 90) {
    return {
      level: 'stop',
      label: 'Стоп',
      description: 'Использовано 90% и более дневного ориентира, пора остановиться.',
    };
  }
  if (percent >= 75) {
    return {
      level: 'high',
      label: 'Притормозите',
      description: 'Использовано 75–90% ориентира, длинные запросы лучше отложить.',
    };
  }
  if (percent >= 50) {
    return {
      level: 'caution',
      label: 'Внимание',
      description: 'Использовано 50–75% дневного ориентира, стоит присматриваться к расходу.',
    };
  }
  return {
    level: 'ok',
    label: 'Спокойно',
    description: 'Менее 50% дневного ориентира — можно работать в обычном режиме.',
  };
}

export function estimateContextWindowPercent(params: {
  queryChars: number;
  extraNotesChars?: number;
  retrievalBudgetChars?: number;
  systemChars?: number;
  mode?: AnalysisMode;
  modelWindowTokens?: number;
}): {
  estimatedTokens: number;
  windowTokens: number;
  contextPercent: number;
} {
  const windowTokens = Math.max(8_000, params.modelWindowTokens ?? DEFAULT_MODEL_WINDOW_TOKENS);
  const retrievalChars = params.retrievalBudgetChars ?? 52_000;
  const systemChars = params.systemChars ?? 3_200;
  const totalInputChars =
    Math.max(0, params.queryChars) +
    Math.max(0, params.extraNotesChars ?? 0) +
    retrievalChars +
    systemChars;

  // Cyrillic + legal text averages ~2.3 chars per token
  const estimatedPromptTokens = Math.ceil(totalInputChars / 2.3);
  const expectedOutputTokens =
    params.mode === 'document' ? 8_000 : params.mode === 'consultation' ? 4_000 : 6_000;

  const estimatedTokens = estimatedPromptTokens + expectedOutputTokens;
  const contextPercent = Math.min(
    100,
    Math.round((estimatedTokens / windowTokens) * 1000) / 10,
  );

  return {
    estimatedTokens,
    windowTokens,
    contextPercent,
  };
}
