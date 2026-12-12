import { Type } from '@google/genai';
import type { PlannerHints } from '../src/utils/legalRetriever';

export const MAX_PLANNER_TOC_CHARS = 12_000;
export const MAX_PLANNER_CASE_CHARS = 5_000;

export const PLANNER_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    issues: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Правовые вопросы дела (3-8 коротких формулировок).',
    },
    articles: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          act: { type: Type.STRING, description: 'Шифр акта из оглавления, например «ПК SA».' },
          article: { type: Type.STRING, description: 'Номер статьи из оглавления, например «12» или «12.1».' },
        },
        required: ['act', 'article'],
      },
      description: 'Статьи из ОГЛАВЛЕНИЯ, которые, вероятно, нужны для разбора (до 40), включая процессуальные и общие нормы.',
    },
    terms: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Юридические термины и синонимы для поиска по тексту законов (до 15), как они звучат в законе, а не в рассказе.',
    },
  },
  required: ['issues', 'articles', 'terms'],
};

export function extractTableOfContents(contextText: string): string {
  const start = contextText.indexOf('=== ОГЛАВЛЕНИЕ БАЗЫ');
  if (start < 0) return '';
  const end = contextText.indexOf('\n=== ВЫДЕРЖКИ ИЗ АКТА', start);
  return contextText.slice(start, end < 0 ? undefined : end).trim();
}

export function buildPlannerPrompt(tableOfContents: string, caseText: string): string {
  const boundedToc = tableOfContents.slice(0, MAX_PLANNER_TOC_CHARS);
  const boundedCase = caseText.slice(0, MAX_PLANNER_CASE_CHARS);
  return `Ты — юридический планировщик. Тебе дано ОГЛАВЛЕНИЕ базы законов штата San Andreas (Orlando) и материалы дела. Текстов статей ты не видишь.
Определи, какие нормы понадобятся для разбора, ТОЛЬКО по оглавлению. Не выдумывай статьи, которых в оглавлении нет. Не анализируй дело и не делай выводов.
Верни JSON с полями:
- issues: правовые вопросы дела;
- articles: статьи из оглавления (акт и номер), которые стоит прочитать (включая все применимые материальные и процессуальные нормы: определения, компетенцию и полномочия, основания и порядок действий, сроки, уведомление/разъяснение прав, обыск и досмотр, допустимость и оценку доказательств, исключения, обжалование и специальные нормы. Не ограничивайся статьями, прямо названными сторонами);
- terms: юридические термины и синонимы, под которыми нужные нормы описаны в законе (не слова из рассказа).

${boundedToc}

=== МАТЕРИАЛЫ ДЕЛА ===
${boundedCase}`;
}

function cleanStrings(value: unknown, max: number, maxLen = 120): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.trim().slice(0, maxLen))
    .filter(Boolean)
    .slice(0, max);
}

export function parsePlannerOutput(raw: string): PlannerHints | null {
  if (!raw || !raw.trim()) return null;
  let candidate = raw.trim();
  const fence = /```(?:json)?\s*([\s\S]*?)\s*```/i.exec(candidate);
  if (fence) candidate = fence[1].trim();
  if (!candidate.startsWith('{')) {
    const a = candidate.indexOf('{');
    const b = candidate.lastIndexOf('}');
    if (a >= 0 && b > a) candidate = candidate.slice(a, b + 1);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const rec = parsed as Record<string, unknown>;

  const articles: PlannerHints['articles'] = [];
  if (Array.isArray(rec.articles)) {
    for (const item of rec.articles) {
      if (!item || typeof item !== 'object') continue;
      const it = item as Record<string, unknown>;
      const article = typeof it.article === 'string' ? it.article.replace(/^(?:ст\.?|статья)\s*/i, '').trim() : '';
      const act = typeof it.act === 'string' ? it.act.trim() : '';
      // Без кода/названия акта одинаковые номера статей могут попасть из разных НПА.
      if (!article || !/^\\d+(?:[.\\-]\\d+)*[а-яa-z]?$/i.test(article) || !act) continue;
      articles.push({ act, article: article.toLowerCase() });
      if (articles.length >= 40) break;
    }
  }
  const terms = [...cleanStrings(rec.terms, 15), ...cleanStrings(rec.issues, 8, 160)];
  if (articles.length === 0 && terms.length === 0) return null;
  return { articles, terms };
}
