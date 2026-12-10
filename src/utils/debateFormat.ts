export const DEBATE_ROUNDS_MARKER = '<!-- DEBATE_ROUNDS_START -->';
export const DEBATE_ROUNDS_HEADING =
  '# Ход прений сторон (раунды 1–2 и самопроверка судьи)';

export interface SplitDebateOutput {
  mainContent: string;
  roundsContent: string | null;
}

export function splitDebateOutput(markdown: string): SplitDebateOutput {
  const normalized = markdown.replace(/\r\n/g, '\n');
  const markerIndex = normalized.indexOf(DEBATE_ROUNDS_MARKER);

  if (markerIndex !== -1) {
    const rawMain = normalized.slice(0, markerIndex).trim();
    const mainContent = rawMain.replace(/\n+---\s*$/, '').trim();
    const roundsContent = normalized
      .slice(markerIndex + DEBATE_ROUNDS_MARKER.length)
      .trim();
    return {
      mainContent,
      roundsContent: roundsContent || null,
    };
  }

  const headingToken = `\n${DEBATE_ROUNDS_HEADING}`;
  const headingIndex = normalized.indexOf(headingToken);
  if (headingIndex !== -1) {
    const rawMain = normalized.slice(0, headingIndex).trim();
    const mainContent = rawMain.replace(/\n+---\s*$/, '').trim();
    const roundsContent = normalized.slice(headingIndex).trim();
    return {
      mainContent,
      roundsContent: roundsContent || null,
    };
  }

  return {
    mainContent: normalized.trim(),
    roundsContent: null,
  };
}

export function stripDebateMarkers(markdown: string): string {
  return markdown
    .replace(/\r\n/g, '\n')
    .replace(/<!--\s*DEBATE_ROUNDS_START\s*-->\s*/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
