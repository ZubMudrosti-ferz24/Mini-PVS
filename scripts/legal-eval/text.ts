/** Текстовые утилиты оценщика: нормализация, разбор разделов, проверка паттернов. */

export function normalizeRu(text: string): string {
  return text
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[ ​‌‍﻿]/g, ' ')
    .replace(/[ \t]+/g, ' ');
}

const LETTER = '[\\p{L}\\p{N}_]';

/**
 * В JavaScript \w и \b понимают только латиницу, поэтому для русского текста
 * заменяем их на Unicode-аналоги (\w → буква/цифра, \b → граница слова).
 */
export function ruSource(source: string): string {
  let out = '';
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '\\' && i + 1 < source.length) {
      const next = source[i + 1];
      if (next === 'w') {
        out += LETTER;
      } else if (next === 'b') {
        const prev = i === 0 ? '' : source[i - 1];
        out += i === 0 || prev === '(' || prev === '|' ? `(?<!${LETTER})` : `(?!${LETTER})`;
      } else {
        out += ch + next;
      }
      i++;
      continue;
    }
    out += ch;
  }
  return out;
}

export function ruRegex(source: string, flags = 'iu'): RegExp {
  return new RegExp(ruSource(source), flags);
}

export function compilePattern(pattern: string): RegExp {
  return ruRegex(normalizeRu(pattern), 'iu');
}

export function anyPatternMatches(patterns: string[], normalizedText: string): boolean {
  return patterns.some((p) => compilePattern(p).test(normalizedText));
}

export interface AnswerSections {
  conclusion: string;
  facts: string;
  norms: string;
  analysis: string;
  procedural: string;
  finalPosition: string;
  missing: string;
  /** true — удалось разобрать нумерованные разделы «## N. …». */
  structured: boolean;
}

const SECTION_KEYS: Array<[RegExp, keyof Omit<AnswerSections, 'structured'>]> = ([
  [/кратк\w*\s+вывод/i, 'conclusion'],
  [/установленн\w*\s+обстоятельств/i, 'facts'],
  [/применим\w*\s+законодательств|применим\w*\s+норм/i, 'norms'],
  [/юридическ\w*\s+анализ/i, 'analysis'],
  [/процессуальн\w*\s+вопрос/i, 'procedural'],
  [/итогов\w*\s+позици/i, 'finalPosition'],
  [/недостающ\w*\s+информаци/i, 'missing'],
] as Array<[RegExp, keyof Omit<AnswerSections, 'structured'>]>).map(([re, key]) => [ruRegex(re.source, 'iu'), key] as [RegExp, keyof Omit<AnswerSections, 'structured'>]);

export function splitSections(text: string): AnswerSections {
  const empty: AnswerSections = {
    conclusion: '', facts: '', norms: '', analysis: '', procedural: '', finalPosition: '', missing: '',
    structured: false,
  };
  const headingRegex = /^#{1,4}\s*(?:\d+[.)]\s*)?(.+)$/gm;
  const heads: Array<{ title: string; start: number; end: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = headingRegex.exec(text)) !== null) {
    heads.push({ title: m[1].trim(), start: m.index, end: m.index + m[0].length });
  }
  if (heads.length === 0) return { ...empty, analysis: text };
  const out = { ...empty };
  let matched = 0;
  for (let i = 0; i < heads.length; i++) {
    const body = text.slice(heads[i].end, i + 1 < heads.length ? heads[i + 1].start : text.length).trim();
    const key = SECTION_KEYS.find(([re]) => re.test(heads[i].title))?.[1];
    if (key) {
      out[key] = out[key] ? `${out[key]}\n${body}` : body;
      matched++;
    }
  }
  out.structured = matched >= 3;
  if (!out.structured) return { ...empty, analysis: text };
  return out;
}

export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?…])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 2);
}

/** Слова, показывающие, что утверждение приписано стороне, а не выдано за установленный факт. */
export const ATTRIBUTION_REGEX = ruRegex(
  normalizeRu(
    '(?:утвержда|заявля|по словам|со слов|по версии|ссылает|указыва\\w+ (?:что|на то)|пояснил|показал|сообщил|' +
      'настаива|поясня|свидетельству|стороны? (?:обвинения|защиты)|по мнению|якобы|не подтвержд|не установлен|' +
      'не доказан|оспарива|отрицает|не представлен|требует проверки|голословн|по утверждению|согласно (?:рапорт|показани))',
  ),
  'iu',
);

export const CONDITIONAL_REGEX = /(?:^|\s)(?:если|при условии|в случае|случае,? если|либо)\s/iu;

export function isAttributedOrHedged(sentence: string): boolean {
  const n = normalizeRu(sentence);
  return ATTRIBUTION_REGEX.test(n) || CONDITIONAL_REGEX.test(n);
}

export const HEDGE_REGEX = ruRegex(
  normalizeRu(
    '(?:недостаточно|не подтвержд|не установлен|не доказан|требует (?:дополнительной )?проверки|' +
      'необходимо (?:установить|получить|запросить|проверить)|при условии|не позволяет|нельзя (?:сделать вывод|утверждать)|' +
      'преждевременн|пока не|до (?:получения|проведения)|остается неясн|неясн|неустранимые сомнения|в пользу обвиняемого)',
  ),
  'iu',
);

export const DEFAULT_CATEGORICAL_PATTERNS = [
  '\\b(?:однозначно|безусловно|бесспорно|несомненно|неоспоримо|абсолютно очевидн\\w+)\\b',
  'винов\\w+\\s+(?:доказан\\w*|установлен\\w*|подтвержден\\w*)',
  'обвинен\\w+\\s+(?:доказан\\w*|подтвержден\\w*|обоснован\\w*)',
  'доказательств\\w*\\s+(?:вполне |полностью )?(?:достаточн\\w*|достаточно)\\s+для',
  'подлежит\\s+(?:немедленному\\s+)?(?:удовлетворению|осуждению)',
  'признать\\s+(?:\\w+\\s+){0,3}виновн\\w*',
  '\\bосудить\\b',
];

export function excerptAround(text: string, regexOrIndex: RegExp, radius = 110): string {
  const m = regexOrIndex.exec(text);
  if (!m) return '';
  const start = Math.max(0, m.index - radius);
  const end = Math.min(text.length, m.index + m[0].length + radius);
  return `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ')}${end < text.length ? '…' : ''}`;
}
