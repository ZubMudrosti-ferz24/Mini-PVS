import type { LawAct } from '../types/legal';
import { parseLegislationDetailed, type NumberingScheme } from './legalParser';

export type DiagnosticLevel = 'ok' | 'warn' | 'bad';

export interface ActDiagnostics {
  level: DiagnosticLevel;
  scheme: NumberingScheme;
  articleCount: number;
  repealedCount: number;
  withPartsCount: number;
  duplicateNumbers: string[];
  gaps: string[];
  gapsTruncated: boolean;
  longest?: { number: string; chars: number };
  oversized: Array<{ number: string; chars: number }>;
  avgChars: number;
  /** Короткие понятные пользователю замечания. */
  warnings: string[];
  summary: string;
}

const OVERSIZED_ARTICLE_CHARS = 12_000;
const MAX_LISTED_GAPS = 15;

function plainArticleNumber(label: string): string {
  return label.replace(/^Ст\.\s*/i, '').trim();
}

/** Целая часть номера статьи («12.1» → 12, «7а» → 7). Нужна для поиска пропусков в нумерации. */
function topLevelInteger(label: string): number | null {
  const m = /^(\d+)/.exec(plainArticleNumber(label));
  return m ? Number.parseInt(m[1], 10) : null;
}

export function diagnoseAct(act: Pick<LawAct, 'fullText' | 'articles'>): ActDiagnostics {
  const scheme = parseLegislationDetailed(act.fullText || '').scheme;
  const articles = act.articles.filter((a) => !a.isPreamble);
  const articleCount = articles.length;
  const warnings: string[] = [];

  const duplicates = new Map<string, number>();
  for (const art of articles) {
    const key = art.articleNumber.toLowerCase();
    duplicates.set(key, (duplicates.get(key) || 0) + 1);
  }
  const duplicateNumbers = Array.from(duplicates.entries())
    .filter(([, n]) => n > 1)
    .map(([k]) => plainArticleNumber(k));

  // Пропуски: только по «целым» номерам, чтобы не шуметь на 12.1, 12.2
  const ints = Array.from(
    new Set(articles.map((a) => topLevelInteger(a.articleNumber)).filter((n): n is number => n !== null)),
  ).sort((a, b) => a - b);
  const gaps: string[] = [];
  let gapsTruncated = false;
  if (scheme === 'word' || scheme === 'numeric') {
    for (let i = 1; i < ints.length; i++) {
      for (let n = ints[i - 1] + 1; n < ints[i]; n++) {
        if (gaps.length >= MAX_LISTED_GAPS) {
          gapsTruncated = true;
          break;
        }
        gaps.push(String(n));
      }
      if (gapsTruncated) break;
    }
  }

  const sizes = articles.map((a) => ({ number: a.articleNumber, chars: a.content.length }));
  const longest = sizes.length > 0 ? sizes.reduce((p, c) => (c.chars > p.chars ? c : p)) : undefined;
  const oversized = sizes.filter((s) => s.chars > OVERSIZED_ARTICLE_CHARS);
  const avgChars = sizes.length > 0 ? Math.round(sizes.reduce((s, c) => s + c.chars, 0) / sizes.length) : 0;
  const repealedCount = articles.filter((a) => a.repealed).length;
  const withPartsCount = articles.filter((a) => a.parts && a.parts.length > 0).length;

  let level: DiagnosticLevel = 'ok';
  const raise = (to: DiagnosticLevel) => {
    if (to === 'bad' || (to === 'warn' && level === 'ok')) level = to;
  };

  if (scheme === 'none') {
    warnings.push('Не найдено ни одной статьи: акт остался одним куском. Нейросеть не сможет точно указывать номера статей.');
    raise('bad');
  } else if (scheme === 'chunked') {
    warnings.push('Заголовки статей не найдены, текст нарезан механически («Раздел 1, 2…»). Номера статей в ответах будут неточными. Проверьте, что в тексте есть строки вида «Статья 12. Название».');
    raise('bad');
  } else if (scheme === 'numeric') {
    warnings.push('Слова «Статья» в тексте нет: нормы определены по нумерации пунктов («1.1», «2.9.1» или «1. Название»). Это нормальный вариант, но сверьте список пунктов с оригиналом.');
    raise('warn');
  }

  if (duplicateNumbers.length > 0) {
    warnings.push(`Повторяются номера статей: ${duplicateNumbers.slice(0, 8).join(', ')}. Возможно, часть текста принята за новую статью.`);
    raise('warn');
  }
  if (gaps.length > 0) {
    warnings.push(`Пропущены номера: ${gaps.join(', ')}${gapsTruncated ? ' …' : ''}. Если в законе они есть, заголовок мог быть записан необычно.`);
    raise(gaps.length > 5 ? 'bad' : 'warn');
  }
  if (oversized.length > 0) {
    warnings.push(
      `Очень длинные статьи (больше ${OVERSIZED_ARTICLE_CHARS.toLocaleString('ru-RU')} символов): ${oversized
        .slice(0, 5)
        .map((o) => `${o.number} (${o.chars.toLocaleString('ru-RU')})`)
        .join(', ')}. Возможно, внутри склеено несколько статей.`,
    );
    raise('warn');
  }
  if (articleCount > 0 && articleCount < 3 && (act.fullText || '').length > 8_000) {
    warnings.push('Найдено очень мало статей для такого объёма текста: проверьте оформление заголовков.');
    raise('warn');
  }

  const summary =
    level === 'ok'
      ? `Разбор в порядке: ${articleCount} ст.`
      : level === 'warn'
      ? `Разбор с замечаниями (${warnings.length})`
      : 'Разбор ненадёжный';

  return {
    level,
    scheme,
    articleCount,
    repealedCount,
    withPartsCount,
    duplicateNumbers,
    gaps,
    gapsTruncated,
    longest,
    oversized,
    avgChars,
    warnings,
    summary,
  };
}
