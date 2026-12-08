import type { ArticleSegment } from '../types/legal';

const ARTICLE_HEADER_REGEX =
  /^(?:(?:Статья|Ст\.?|ст\.?)\s+([0-9]+(?:[.\-][0-9]+)*[а-яА-Яa-zA-Z]?)\.?\s*(.*)|(?:Глава|Раздел)\s+([IVXLCDM0-9]+)\.?\s*(.*))$/i;

export function parseLegislationText(rawText: string): ArticleSegment[] {
  const normalized = rawText.replace(/\r\n/g, '\n').trim();
  if (!normalized) {
    return [];
  }

  const lines = normalized.split('\n');
  const segments: ArticleSegment[] = [];
  let currentNumber = '';
  let currentHeading = '';
  let buffer: string[] = [];
  let currentSectionPrefix = '';

  const flushBuffer = () => {
    const content = buffer.join('\n').trim();
    if (!content) return;
    const idx = segments.length + 1;
    const num = currentNumber || `Фрагмент ${idx}`;
    const heading = currentHeading || (currentSectionPrefix ? currentSectionPrefix : `Положение ${idx}`);
    segments.push({
      id: `seg_${idx}`,
      articleNumber: num,
      heading,
      content,
      charCount: content.length,
    });
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();
    const match = trimmed.match(ARTICLE_HEADER_REGEX);

    if (match) {
      // Group 3/4 = Глава / Раздел; Group 1/2 = Статья / Ст.
      if (match[3]) {
        if (buffer.length > 0 && currentNumber) {
          flushBuffer();
          buffer = [];
          currentNumber = '';
          currentHeading = '';
        }
        currentSectionPrefix = trimmed;
        buffer.push(trimmed);
      } else if (match[1]) {
        if (buffer.length > 0 && currentNumber) {
          flushBuffer();
          buffer = [];
        }
        currentNumber = `Ст. ${match[1]}`;
        const rawTitle = (match[2] || '').trim();
        currentHeading = rawTitle
          ? rawTitle.slice(0, 140)
          : currentSectionPrefix || `Статья ${match[1]}`;
        buffer.push(trimmed);
      }
    } else {
      buffer.push(line);
    }
  }

  flushBuffer();

  // If no explicit article markers were detected and text is huge, split cleanly by ~3500 chars
  if (segments.length === 1 && segments[0].articleNumber.startsWith('Фрагмент') && normalized.length > 4500) {
    return splitLargeUnstructuredText(normalized, 3500);
  }

  return segments;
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
