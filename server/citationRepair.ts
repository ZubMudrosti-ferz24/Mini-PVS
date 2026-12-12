import type { VerifiedCitationRef } from '../src/types/legal';
import {
  describeCitationProblems,
  isProblemCitation,
  verifyCitationsAgainstPromptContext,
  type PassedArticleSegment,
} from '../src/utils/citationVerifier';
import type { LlmGenerateResult } from './llm/types';

export interface RepairRunner {
  (params: {
    system: string;
    prompt: string;
    compactPromptBuilder?: (maxInputTokens: number) => { system?: string; prompt: string } | null;
    signal?: AbortSignal;
  }): Promise<LlmGenerateResult>;
}

export interface RepairOutcome {
  text: string;
  verified: VerifiedCitationRef[];
  repaired: boolean;
  problemsBefore: number;
  problemsAfter: number;
  result?: LlmGenerateResult;
  /** Почему исправление не применено (для логов). */
  skippedReason?: string;
}

const MAX_ARTICLES_FOR_REPAIR = 8;
const MAX_ARTICLE_CHARS = 3_500;
export const MAX_REPAIR_PROMPT_CHARS = 80_000;
const MIN_COMPACT_ARTICLE_CHARS = 300;

function numberMatches(articleNumber: string, wanted: string): boolean {
  const art = articleNumber.toLowerCase().replace(/^(?:ст\.?|статья)\s*/i, '').trim();
  const target = wanted.toLowerCase().trim();
  return art === target;
}

/** Подлинные тексты статей, которые нужны модели, чтобы исправить отмеченные ссылки. */
export function collectArticlesForRepair(
  problems: VerifiedCitationRef[],
  selected: PassedArticleSegment[],
  allSegments: PassedArticleSegment[],
): PassedArticleSegment[] {
  const picked = new Map<string, PassedArticleSegment>();
  const keyOf = (s: PassedArticleSegment) => `${s.actId}::${s.articleNumber}`;
  const add = (s: PassedArticleSegment | undefined) => {
    if (!s || picked.size >= MAX_ARTICLES_FOR_REPAIR) return;
    picked.set(keyOf(s), s);
  };

  for (const ref of problems) {
    // 1) статья уже сопоставлена (цитата не совпала, нет части и т.п.)
    if (ref.matchedShortCode && ref.matchedArticleLabel) {
      add(
        (ref.matchedActId
          ? allSegments.find(
              (s) => s.actId === ref.matchedActId && s.articleNumber === ref.matchedArticleLabel,
            ) || selected.find(
              (s) => s.actId === ref.matchedActId && s.articleNumber === ref.matchedArticleLabel,
            )
          : allSegments.find(
              (s) => s.shortCode === ref.matchedShortCode && s.articleNumber === ref.matchedArticleLabel,
            ) || selected.find(
              (s) => s.shortCode === ref.matchedShortCode && s.articleNumber === ref.matchedArticleLabel,
            )),
      );
      continue;
    }
    // 2) «по памяти»: берём настоящую статью с таким номером из базы
    if (ref.status === 'not_in_prompt') {
      const candidates = allSegments.filter((s) => numberMatches(s.articleNumber, ref.articleNumber));
      const hinted = ref.actHint
        ? candidates.filter((s) => `${s.shortCode} ${s.actTitle}`.toLowerCase().includes(ref.actHint!.toLowerCase().replace(/[^a-zа-яё0-9 ]/gi, '').trim()))
        : [];
      add((hinted.length > 0 ? hinted : candidates)[0]);
    }
  }
  return Array.from(picked.values());
}

export function buildRepairPrompt(
  originalText: string,
  problems: VerifiedCitationRef[],
  articles: PassedArticleSegment[],
  options: { maxChars?: number } = {},
): string | null {
  let articleCharLimit = MAX_ARTICLE_CHARS;
  const render = () => {
    const articleBlocks = articles
      .map((a) => {
        const id = a.normId || `${a.shortCode}:${a.articleNumber}`;
        const body = a.content.length > articleCharLimit ? `${a.content.slice(0, articleCharLimit)}\\n[…]` : a.content;
        return `[НОРМА ${id} | ${a.actTitle}]\\n${body}\\n[КОНЕЦ НОРМЫ ${id}]`;
      })
      .join('\\n\\n');

    return `Ниже юридический разбор и список ссылок на нормы, которые не прошли автоматическую проверку по тексту базы.

ЗАДАЧА: исправь ТОЛЬКО отмеченные места. Для каждой отмеченной ссылки сделай одно из двух:
а) замени её на верную ссылку и ДОСЛОВНУЮ цитату из подлинного текста статьи ниже (формат: «- **Ст. N АКТ** — суть», следующая строка «  Цитата: «…»»);
б) если опоры в подлинных текстах нет, убери или смягчи само утверждение и пометь его [ПРОВЕРИТЬ ПО ИГРОВОМУ ЗАКОНОДАТЕЛЬСТВУ].
Не меняй остальной текст, заголовки разделов, структуру и выводы, которые не зависят от отмеченных ссылок. Не добавляй новых норм, которых нет в подлинных текстах ниже. Если исправление меняет вывод, измени его минимально и честно.
Верни ПОЛНЫЙ исправленный текст разбора без пояснений и без служебных пометок.

=== ОТМЕЧЕННЫЕ ССЫЛКИ ===
${describeCitationProblems(problems)}

=== ПОДЛИННЫЕ ТЕКСТЫ СТАТЕЙ ===
${articleBlocks || '(подходящих статей в базе не найдено: убери утверждения, опирающиеся на эти ссылки, или пометь их для проверки)'}

=== ТЕКСТ РАЗБОРА ДЛЯ ИСПРАВЛЕНИЯ ===
${originalText}`;
  };

  let prompt = render();
  const maxChars = options.maxChars;
  while (maxChars && prompt.length > maxChars && articleCharLimit > MIN_COMPACT_ARTICLE_CHARS) {
    articleCharLimit = Math.max(MIN_COMPACT_ARTICLE_CHARS, Math.floor(articleCharLimit * 0.65));
    prompt = render();
  }
  if (maxChars && prompt.length > maxChars) return null;
  return prompt;
}

function countHeadings(text: string): number {
  return (text.match(/^#{1,3}\s/gm) || []).length;
}

export async function repairCitationsIfNeeded(params: {
  text: string;
  verified: VerifiedCitationRef[];
  selectedArticles: PassedArticleSegment[];
  allSegments: PassedArticleSegment[];
  system: string;
  enabled: boolean;
  signal?: AbortSignal;
  run: RepairRunner;
}): Promise<RepairOutcome> {
  const { text, verified, selectedArticles, allSegments, system, enabled, signal, run } = params;
  const problems = verified.filter(isProblemCitation);
  const base: RepairOutcome = {
    text,
    verified,
    repaired: false,
    problemsBefore: problems.length,
    problemsAfter: problems.length,
  };
  if (!enabled) return { ...base, skippedReason: 'disabled' };
  if (signal?.aborted) throw new DOMException('Генерация остановлена пользователем.', 'AbortError');
  if (problems.length === 0) return { ...base, skippedReason: 'no-problems' };

  const articles = collectArticlesForRepair(problems, selectedArticles, allSegments);
  const prompt = buildRepairPrompt(text, problems, articles);
  if (!prompt || prompt.length > MAX_REPAIR_PROMPT_CHARS) {
    return { ...base, skippedReason: 'prompt-too-large' };
  }

  let result: LlmGenerateResult;
  try {
    result = await run({
      system,
      prompt,
      signal,
      compactPromptBuilder: (maxInputTokens) => {
        const promptBudget = Math.floor(maxInputTokens * 2.1) - system.length - 800;
        if (promptBudget < text.length + 1200) return null;
        const compactPrompt = buildRepairPrompt(text, problems, articles, { maxChars: promptBudget });
        return compactPrompt ? { system, prompt: compactPrompt } : null;
      },
    });
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw new DOMException('Генерация остановлена пользователем.', 'AbortError');
    }
    return { ...base, skippedReason: `repair-failed: ${err instanceof Error ? err.message : String(err)}` };
  }

  const candidate = (result.text || '').trim();
  if (!candidate) return { ...base, result, skippedReason: 'empty' };
  // Защита от «обрезанного» или переписанного заново ответа
  if (candidate.length < text.length * 0.5) return { ...base, result, skippedReason: 'too-short' };
  if (countHeadings(text) >= 3 && countHeadings(candidate) < countHeadings(text) - 1) {
    return { ...base, result, skippedReason: 'structure-lost' };
  }

  // Статьи, которые мы показали модели только при исправлении, считаются выданными лишь для дословно подтверждённых цитат:
  // голая ссылка на такую статью без цитаты по-прежнему считается ссылкой «по памяти».
  const passed = [...selectedArticles];
  const extraKeys = new Set<string>();
  for (const a of articles) {
    if (!passed.some((p) => p.actId === a.actId && p.articleNumber === a.articleNumber)) {
      passed.push(a);
      extraKeys.add(`${a.actId}::${a.articleNumber}`);
    }
  }
  const reverified = verifyCitationsAgainstPromptContext(candidate, passed, { allArticles: allSegments }).map(
    (ref): VerifiedCitationRef => {
      const isExtra = ref.found && Boolean(ref.matchedActId && ref.matchedArticleLabel) && extraKeys.has(`${ref.matchedActId}::${ref.matchedArticleLabel}`);
      if (isExtra && ref.status !== 'verbatim') {
        return {
          ...ref,
          status: 'not_in_prompt',
          statusNote: 'Статья не выдавалась модели в исходном запросе, а цитаты для проверки нет.',
        };
      }
      return ref;
    },
  );
  const after = reverified.filter(isProblemCitation).length;

  if (after >= problems.length) {
    return { ...base, result, problemsAfter: after, skippedReason: 'not-better' };
  }
  return {
    text: candidate,
    verified: reverified,
    repaired: true,
    problemsBefore: problems.length,
    problemsAfter: after,
    result,
  };
}
