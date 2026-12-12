import type { ArticleSegment, LawAct } from '../types/legal';

/**
 * Служебные функции для устойчивых идентификаторов норм («ПК SA:ст.12») и для сравнения цитат с текстом статьи.
 * Не зависят от ИИ: используются и в промпте (этикетки статей), и в серверной проверке ссылок.
 */

/** Код акта для идентификаторов норм. Если shortCode повторяется, добавляется суффикс #2, #3… */
export function buildActCodes(acts: Array<Pick<LawAct, 'id' | 'shortCode' | 'title'>>): Map<string, string> {
  const result = new Map<string, string>();
  const seen = new Map<string, number>();
  for (const act of acts) {
    const base = (act.shortCode || act.title || 'НПА').replace(/\s+/g, ' ').trim() || 'НПА';
    const count = (seen.get(base) || 0) + 1;
    seen.set(base, count);
    result.set(act.id, count === 1 ? base : `${base}#${count}`);
  }
  return result;
}

export function articleLabelForNormId(articleNumber: string): string {
  const trimmed = articleNumber.trim();
  const m = /^Ст\.\s*(.+)$/i.exec(trimmed);
  if (m) return `ст.${m[1].trim()}`;
  return trimmed.toLowerCase().replace(/\s+/g, '');
}

export function buildNormId(actCode: string, articleNumber: string): string {
  return `${actCode}:${articleLabelForNormId(articleNumber)}`;
}

/** Только буквы и цифры, нижний регистр, ё→е. Нужен для сравнения цитаты с текстом независимо от пробелов и знаков. */
export function squashText(text: string): string {
  return text
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9]+/g, '');
}

function wordsOf(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/ё/g, 'е')
    .split(/[^a-zа-я0-9]+/)
    .filter(Boolean);
}

export type QuoteMatchKind = 'exact' | 'near' | 'none';

/** Фрагменты цитаты, разделённые многоточием/[...], проверяются по отдельности. */
function splitQuoteFragments(quote: string): string[] {
  return quote
    .split(/\[\s*\.{2,}\s*\]|\[\s*…\s*\]|…|\.{3,}/)
    .map((f) => f.trim())
    .filter((f) => squashText(f).length >= 4);
}

/**
 * Сравнение цитаты с текстом статьи:
 * - exact: все фрагменты цитаты дословно присутствуют в статье (без учёта пробелов, знаков и регистра);
 * - near: слова цитаты почти целиком есть в статье, но порядок/формулировка отличаются (перефразирование);
 * - none: цитаты в статье нет.
 */
export function matchQuoteInArticle(quote: string, articleText: string): QuoteMatchKind {
  const fragments = splitQuoteFragments(quote);
  if (fragments.length === 0) return 'none';
  // Keep token boundaries: removing every separator can falsely accept "закон"
  // as an exact quote inside "незаконность".
  const normalizeQuote = (value: string) =>
    value.toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/g, ' ').trim();
  const normalizedArticle = ` ${normalizeQuote(articleText)} `;
  if (fragments.every((fragment) => {
    const normalizedFragment = normalizeQuote(fragment);
    return normalizedFragment.length > 0 && normalizedArticle.includes(` ${normalizedFragment} `);
  })) return 'exact';

  // «Похоже, но не дословно»: сравниваем тройки слов
  const articleWords = wordsOf(articleText);
  const articleTrigrams = new Set<string>();
  for (let i = 0; i + 2 < articleWords.length; i++) {
    articleTrigrams.add(`${articleWords[i]} ${articleWords[i + 1]} ${articleWords[i + 2]}`);
  }
  let total = 0;
  let hit = 0;
  for (const fragment of fragments) {
    const w = wordsOf(fragment);
    for (let i = 0; i + 2 < w.length; i++) {
      total++;
      if (articleTrigrams.has(`${w[i]} ${w[i + 1]} ${w[i + 2]}`)) hit++;
    }
  }
  if (total >= 3 && hit / total >= 0.6) return 'near';
  return 'none';
}

export interface ClauseHint {
  part?: string;
  point?: string;
}

/** «п. 3 ч. 2» → { part: '2', point: '3' } */
export function parseClauseHint(hint: string | undefined): ClauseHint {
  if (!hint) return {};
  const part = /(?:ч\.|част[ьи])\s*(\d+(?:\.\d+)*)/i.exec(hint);
  const point = /(?:п\.|пункт[аеу]?|пп\.)\s*(?:[«\"']\s*)?([а-яa-z]|\d+(?:\.\d+)*[а-яa-z]?)(?:\s*[»\"'])?/i.exec(hint);
  return {
    part: part ? part[1] : undefined,
    point: point ? point[1].toLowerCase() : undefined,
  };
}

/**
 * Есть ли в статье указанные часть/пункт.
 * 'unknown' — структура статьи не размечена, проверить нельзя (это не ошибка).
 */
export function checkClauseInSegment(
  segment: Pick<ArticleSegment, 'parts'>,
  hint: ClauseHint,
): 'yes' | 'no' | 'unknown' {
  if (!hint.part && !hint.point) return 'yes';
  const parts = segment.parts;
  if (!parts || parts.length === 0) return 'unknown';

  if (hint.part) {
    const part = parts.find((p) => p.number === hint.part);
    if (!part) {
      // «ч. 2.1» может быть записана как пункт «2.1» внутри другой части
      const asPoint = parts.some((p) => p.points.some((pt) => pt.label === hint.part));
      if (!asPoint) return 'no';
      // Номер части встретился как пункт; вложенный пункт без явной иерархии проверить нельзя.
      return hint.point ? 'unknown' : 'yes';
    }
    if (hint.point) {
      if (part.points.length === 0) return 'unknown';
      return part.points.some((pt) => pt.label === hint.point) ? 'yes' : 'no';
    }
    return 'yes';
  }

  if (hint.point) {
    const anyHas = parts.some(
      (p) => p.number === hint.point || p.points.some((pt) => pt.label === hint.point),
    );
    return anyHas ? 'yes' : 'no';
  }
  return 'yes';
}
