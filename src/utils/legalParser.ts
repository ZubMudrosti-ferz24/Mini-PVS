import type { ArticlePart, ArticlePoint, ArticleSegment } from '../types/legal';

/**
 * Схема нумерации, по которой удалось разобрать акт:
 * - word: «Статья N» / «Ст. N»;
 * - numeric: «1. Название», «1.1. Название» без слова «Статья» (менее надёжно);
 * - none: заголовков не найдено, акт остался одним куском;
 * - chunked: заголовков не найдено, текст нарезан механически по размеру.
 */
export type NumberingScheme = 'word' | 'numeric' | 'none' | 'chunked';

export interface ParsedLegislation {
  segments: ArticleSegment[];
  scheme: NumberingScheme;
}

// «Статья 12. Название», «Статья 12.1 Название», «Ст. 12-1», «Статья № 5.» — слово «Статья» только с заглавной буквы.
const ARTICLE_WORD_REGEX =
  /^(?:Статья|Ст\.)\s*(?:№\s*)?(\d+(?:[.\-–]\d+)*[а-яА-Яa-zA-Z]?)(?![\dа-яА-Яa-zA-Z])\s*([.:)–—-])?\s*(.*)$/;

const CHAPTER_REGEX = /^(?:Глава|Раздел)\s+([IVXLCDM0-9]+)(?![а-яА-Яa-zA-Z])\.?\s*(.*)$/;

// Строка вида «1. Название» / «1.1. Название» (для актов без слова «Статья»).
const NUMERIC_HEADER_REGEX = /^(\d{1,3}(?:\.\d{1,3}){0,2})\.\s+([А-ЯЁA-Z][^\n]{1,119})$/;

// Строка вида «2.9 Текст нормы» / «2.9.1 Текст» (нумерация «глава.пункт» без точки после номера и без заголовка).
const CLAUSE_HEADER_REGEX = /^(\d{1,3}(?:\.\d{1,3}){1,3})\s+(\S.*)$/;

// Мусорные строки, попадающие при копировании с форумов: имена картинок.
const IMAGE_LINE_REGEX = /^\S+\.(?:png|jpe?g|gif|webp|bmp)$/i;

const PART_REGEX = /^(?:Часть\s+)?(\d{1,3}(?:\.\d{1,3}){0,3})\.\s+(\S.*)$/;
const POINT_REGEX = /^(?:(\d{1,3})\)|([а-яёa-z])\)|п\.\s*(\d{1,3}(?:\.\d{1,3})?))\s+(\S.*)$/i;

// Если после «Статья 5» идёт это, перед нами ссылка внутри предложения, а не заголовок.
const REFERENCE_TAIL_REGEX =
  /^(?:УК|ПК|УПК|ГК|АК|КоАП|ТК|СК|НК|ЭК|ДК|Кодекс[а-яё]*|Конституц[а-яё]*|Закон[а-яё]*|РФ|SA)(?=$|[^а-яёА-ЯЁa-zA-Z0-9])/;

const REPEALED_ANYWHERE_REGEX =
  /(?:утратил[аио]?\s+силу|утративш[а-яё]+\s+силу|исключен[аыо]?(?![а-яё])|не\s+действует|отмен[её]н[аыо]?(?![а-яё]))/i;
const REPEALED_AT_START_REGEX =
  /^[\s[(«"—–-]*(?:утратил[аио]?\s+силу|утративш[а-яё]+\s+силу|исключен[аыо]?(?![а-яё])|не\s+действует|отмен[её]н[аыо]?(?![а-яё]))/i;

function isReferenceNotHeader(rest: string, separator: string | undefined): boolean {
  const r = rest.trim();
  if (!r) return false;
  if (/[,;]$/.test(r)) return true;
  if (REFERENCE_TAIL_REGEX.test(r)) return true;
  if (!separator) {
    // «Статья 5 настоящего Кодекса…» / очень длинная строка без точки после номера — это продолжение предложения.
    if (/^[а-яё]/.test(r)) return true;
    if (r.length > 120) return true;
  }
  return false;
}

interface ArticleMarker {
  kind: 'article';
  lineIndex: number;
  number: string;
  title: string;
}

interface ChapterMarker {
  kind: 'chapter';
  lineIndex: number;
  text: string;
}

type Marker = ArticleMarker | ChapterMarker;

function matchWordArticle(trimmed: string): { number: string; title: string } | null {
  if (trimmed.length > 400) return null;
  const m = ARTICLE_WORD_REGEX.exec(trimmed);
  if (!m) return null;
  const number = m[1].replace(/–/g, '-');
  const separator = m[2];
  const rest = (m[3] || '').trim();
  if (isReferenceNotHeader(rest, separator)) return null;
  return { number, title: rest };
}

function matchChapter(trimmed: string): string | null {
  if (trimmed.length > 220) return null;
  const m = CHAPTER_REGEX.exec(trimmed);
  if (!m) return null;
  const rest = (m[2] || '').trim();
  // «Раздел 3 настоящего Кодекса…» внутри текста — не заголовок.
  if (/^[а-яё]/.test(rest) || /[,;]$/.test(rest)) return null;
  return trimmed;
}

function compareNumberTuples(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? -1) - (pb[i] ?? -1);
    if (d !== 0) return d;
  }
  return 0;
}

function isMostlyAscending(candidates: ArticleMarker[]): boolean {
  let ascending = 0;
  for (let i = 1; i < candidates.length; i++) {
    if (compareNumberTuples(candidates[i].number, candidates[i - 1].number) >= 0) ascending++;
  }
  return ascending / (candidates.length - 1) >= 0.6;
}

/** Нумерованные пункты «2.9 Текст…»: каждый пункт — отдельная норма (на них ссылаются как «п. 2.9»). */
function detectClauseHeaders(lines: string[]): ArticleMarker[] {
  const candidates: ArticleMarker[] = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const m = CLAUSE_HEADER_REGEX.exec(trimmed);
    if (!m) continue;
    // «12.30 часов», «3.5 млн» и т.п.: после номера должна идти буква.
    if (!/^[А-ЯЁA-Zа-яёa-z«"(\[]/.test(m[2])) continue;
    candidates.push({
      kind: 'article',
      lineIndex: i,
      number: m[1],
      title: m[2].replace(/\s+/g, ' ').slice(0, 120).replace(/[\s.,;:]+$/, ''),
    });
  }
  if (candidates.length < 3) return [];
  return isMostlyAscending(candidates) ? candidates : [];
}

function detectNumericHeaders(lines: string[]): ArticleMarker[] {
  const candidates: ArticleMarker[] = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const m = NUMERIC_HEADER_REGEX.exec(trimmed);
    if (!m) continue;
    const title = m[2].trim();
    const words = title.split(/\s+/).length;
    if (/[;,:]$/.test(title)) continue;
    if (/\.$/.test(title) && words > 5) continue;
    candidates.push({ kind: 'article', lineIndex: i, number: m[1], title: title.replace(/\.$/, '') });
  }
  if (candidates.length < 3) return [];
  if (!isMostlyAscending(candidates)) return [];
  return candidates;
}

function stripHeaderLine(lines: string[]): string[] {
  return lines.slice(1);
}

export function parseArticleParts(bodyLines: string[]): ArticlePart[] | undefined {
  const parts: ArticlePart[] = [];
  let current: ArticlePart | null = null;
  let currentPoint: ArticlePoint | null = null;
  let markerSeen = false;

  const ensurePart = (): ArticlePart => {
    if (!current) {
      current = { number: '', text: '', points: [] };
      parts.push(current);
    }
    return current;
  };

  for (const rawLine of bodyLines) {
    const line = rawLine.trim();
    if (!line) continue;

    const partMatch = PART_REGEX.exec(line);
    if (partMatch) {
      markerSeen = true;
      current = { number: partMatch[1], text: partMatch[2].trim(), points: [] };
      parts.push(current);
      currentPoint = null;
      continue;
    }

    const pointMatch = POINT_REGEX.exec(line);
    if (pointMatch) {
      markerSeen = true;
      const label = (pointMatch[1] || pointMatch[2] || pointMatch[3] || '').toLowerCase();
      const part = ensurePart();
      currentPoint = { label, text: pointMatch[4].trim() };
      part.points.push(currentPoint);
      continue;
    }

    if (currentPoint) {
      currentPoint.text = `${currentPoint.text}\n${line}`;
    } else {
      const part = ensurePart();
      part.text = part.text ? `${part.text}\n${line}` : line;
    }
  }

  return markerSeen ? parts : undefined;
}

function isRepealed(heading: string, bodyText: string): boolean {
  if (REPEALED_ANYWHERE_REGEX.test(heading)) return true;
  const body = bodyText.trim();
  if (!body) return false;
  return body.length <= 300 && REPEALED_AT_START_REGEX.test(body);
}

export function parseLegislationDetailed(rawText: string): ParsedLegislation {
  const normalized = rawText
    .replace(/\r\n/g, '\n')
    .replace(/[\u200b\u200c\u200d\ufeff]/g, '')
    .split('\n')
    .filter((l) => !IMAGE_LINE_REGEX.test(l.trim()))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!normalized) {
    return { segments: [], scheme: 'none' };
  }

  const lines = normalized.split('\n').map((l) => l.trimEnd());
  const markers: Marker[] = [];
  let scheme: NumberingScheme = 'word';

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    const article = matchWordArticle(trimmed);
    if (article) {
      markers.push({ kind: 'article', lineIndex: i, number: article.number, title: article.title });
      continue;
    }
    const chapter = matchChapter(trimmed);
    if (chapter) {
      markers.push({ kind: 'chapter', lineIndex: i, text: chapter });
    }
  }

  let articleMarkers = markers.filter((m): m is ArticleMarker => m.kind === 'article');

  if (articleMarkers.length === 0) {
    const numeric = detectNumericHeaders(lines);
    if (numeric.length > 0) {
      scheme = 'numeric';
      // Для нумерации без слова «Статья» главы тоже оставляем (если есть)
      const chapters = markers.filter((m): m is ChapterMarker => m.kind === 'chapter');
      markers.length = 0;
      markers.push(...numeric, ...chapters);
      markers.sort((a, b) => a.lineIndex - b.lineIndex);
      articleMarkers = numeric;
    }
  }

  if (articleMarkers.length === 0) {
    const clauses = detectClauseHeaders(lines);
    if (clauses.length > 0) {
      scheme = 'numeric';
      const chapters = markers.filter((m): m is ChapterMarker => m.kind === 'chapter');
      markers.length = 0;
      markers.push(...clauses, ...chapters);
      markers.sort((a, b) => a.lineIndex - b.lineIndex);
      articleMarkers = clauses;
    }
  }

  if (articleMarkers.length === 0) {
    if (normalized.length > 4500) {
      return { segments: splitLargeUnstructuredText(normalized, 3500), scheme: 'chunked' };
    }
    return {
      segments: [
        {
          id: 'seg_1',
          articleNumber: 'Фрагмент 1',
          heading: 'Положение 1',
          content: normalized,
          charCount: normalized.length,
        },
      ],
      scheme: 'none',
    };
  }

  const segments: ArticleSegment[] = [];
  const firstArticleLine = articleMarkers[0].lineIndex;

  // Преамбула: всё до первой статьи, кроме строк «Глава/Раздел» (они переходят в первую статью).
  const chapterMarkersBefore = new Set(
    markers.filter((m) => m.kind === 'chapter' && m.lineIndex < firstArticleLine).map((m) => m.lineIndex),
  );
  const preambleLines: string[] = [];
  for (let i = 0; i < firstArticleLine; i++) {
    if (chapterMarkersBefore.has(i)) continue;
    preambleLines.push(lines[i]);
  }
  const preambleText = preambleLines.join('\n').trim();
  if (preambleText) {
    segments.push({
      id: `seg_${segments.length + 1}`,
      articleNumber: 'Преамбула',
      heading: 'Преамбула и общие положения',
      content: preambleText,
      charCount: preambleText.length,
      isPreamble: true,
    });
  }

  let currentChapter = '';
  let pendingChapterLines: string[] = [];

  // Главы до первой статьи
  for (const m of markers) {
    if (m.kind === 'chapter' && m.lineIndex < firstArticleLine) {
      currentChapter = m.text;
      pendingChapterLines.push(m.text);
    }
  }

  for (let a = 0; a < articleMarkers.length; a++) {
    const marker = articleMarkers[a];
    const nextArticleLine = a + 1 < articleMarkers.length ? articleMarkers[a + 1].lineIndex : lines.length;

    // Главы, стоящие между этой статьёй и следующей: заканчивают эту статью, переходят в начало следующей.
    const chaptersInside = markers.filter(
      (m): m is ChapterMarker =>
        m.kind === 'chapter' && m.lineIndex > marker.lineIndex && m.lineIndex < nextArticleLine,
    );
    const chapterLineSet = new Set(chaptersInside.map((c) => c.lineIndex));

    const articleLines: string[] = [];
    for (let i = marker.lineIndex; i < nextArticleLine; i++) {
      if (chapterLineSet.has(i)) continue;
      articleLines.push(lines[i]);
    }

    const bodyLines = stripHeaderLine(articleLines);
    const bodyText = bodyLines.join('\n').trim();
    const headerLine = articleLines[0].trim();
    const contentCore = [headerLine, ...bodyLines].join('\n').trim();
    const content = pendingChapterLines.length
      ? `${pendingChapterLines.join('\n')}\n${contentCore}`
      : contentCore;

    const number = `Ст. ${marker.number}`;
    const heading = marker.title
      ? marker.title.slice(0, 140)
      : currentChapter || `Статья ${marker.number}`;

    const segment: ArticleSegment = {
      id: `seg_${segments.length + 1}`,
      articleNumber: number,
      heading,
      content,
      charCount: content.length,
    };
    if (currentChapter) segment.chapter = currentChapter;
    if (isRepealed(marker.title, bodyText)) segment.repealed = true;
    const parts = parseArticleParts(bodyLines);
    if (parts) segment.parts = parts;
    segments.push(segment);

    pendingChapterLines = chaptersInside.map((c) => c.text);
    if (chaptersInside.length > 0) {
      currentChapter = chaptersInside[chaptersInside.length - 1].text;
    }
  }

  return { segments, scheme };
}

export function parseLegislationText(rawText: string): ArticleSegment[] {
  return parseLegislationDetailed(rawText).segments;
}

function splitLargeUnstructuredText(text: string, targetChars: number): ArticleSegment[] {
  const paragraphs = text.split(/\n{2,}/);
  const result: ArticleSegment[] = [];
  let current = '';

  for (const para of paragraphs) {
    if (current.length + para.length + 2 > targetChars && current.length > 0) {
      const idx = result.length + 1;
      const firstLine = current.split('\n')[0].trim().slice(0, 90);
      result.push({
        id: `seg_${idx}`,
        articleNumber: `Раздел ${idx}`,
        heading: firstLine || `Фрагмент ${idx}`,
        content: current.trim(),
        charCount: current.trim().length,
      });
      current = para;
    } else {
      current = current ? `${current}\n\n${para}` : para;
    }
  }

  if (current.trim()) {
    const idx = result.length + 1;
    const firstLine = current.split('\n')[0].trim().slice(0, 90);
    result.push({
      id: `seg_${idx}`,
      articleNumber: `Раздел ${idx}`,
      heading: firstLine || `Фрагмент ${idx}`,
      content: current.trim(),
      charCount: current.trim().length,
    });
  }

  return result;
}

export function chunkTextForFirestore(rawText: string, maxChunkChars = 300000): string[] {
  const normalized = rawText.replace(/\r\n/g, '\n');
  if (!normalized) return [''];
  if (normalized.length <= maxChunkChars) return [normalized];

  const chunks: string[] = [];
  let offset = 0;
  while (offset < normalized.length) {
    let end = Math.min(offset + maxChunkChars, normalized.length);
    if (end < normalized.length) {
      const lastNewline = normalized.lastIndexOf('\n', end);
      if (lastNewline > offset + Math.floor(maxChunkChars * 0.6)) {
        end = lastNewline + 1;
      }
    }
    chunks.push(normalized.slice(offset, end));
    offset = end;
  }
  return chunks;
}

export function reconstructTextFromChunks(
  chunks: Array<{ chunkIndex: number; content: string }>,
): string {
  return [...chunks]
    .sort((a, b) => a.chunkIndex - b.chunkIndex)
    .map((c) => c.content)
    .join('');
}
