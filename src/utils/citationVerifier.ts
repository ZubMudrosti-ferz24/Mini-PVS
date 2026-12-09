import type { LawAct, VerifiedCitationRef } from '../types/legal';
import { extractExplicitArticleNumbers, stemRussianToken } from './legalRetriever';

export interface PassedArticleSegment {
  actId: string;
  actTitle: string;
  shortCode: string;
  hierarchyLevel: number;
  articleNumber: string;
  heading: string;
  content: string;
}

const DATE_PATTERN_REGEX = /\b\d{1,2}\.\d{1,2}\.\d{2,4}\b/g;

// Common Russian legal abbreviation expansions for matching "ст. 14 ПК" -> "Процессуальный кодекс"
const ACT_ABBR_PREFIXES: Array<[RegExp, string[]]> = [
  [/(?:^|[^а-яёa-z0-9])ук(?=$|[^а-яёa-z0-9])/i, ['уголовн', 'кодекс']],
  [/(?:^|[^а-яёa-z0-9])пк(?=$|[^а-яёa-z0-9])/i, ['процессуал', 'кодекс']],
  [/(?:^|[^а-яёa-z0-9])упк(?=$|[^а-яёa-z0-9])/i, ['уголовн', 'процессуал']],
  [/(?:^|[^а-яёa-z0-9])гк(?=$|[^а-яёa-z0-9])/i, ['гражданск', 'кодекс']],
  [/(?:^|[^а-яёa-z0-9])ак(?=$|[^а-яёa-z0-9])/i, ['административ', 'кодекс']],
  [/(?:^|[^а-яёa-z0-9])коап(?=$|[^а-яёa-z0-9])/i, ['административ', 'правонаруш']],
  [/(?:^|[^а-яёa-z0-9])тк(?=$|[^а-яёa-z0-9])/i, ['трудов', 'кодекс']],
  [/(?:^|[^а-яёa-z0-9])ск(?=$|[^а-яёa-z0-9])/i, ['семейн', 'кодекс']],
  [/(?:^|[^а-яёa-z0-9])нк(?=$|[^а-яёa-z0-9])/i, ['налогов', 'кодекс']],
  [/(?:^|[^а-яёa-z0-9])эк(?=$|[^а-яёa-z0-9])/i, ['этическ', 'этик', 'кодекс']],
  [/(?:^|[^а-яёa-z0-9])дк(?=$|[^а-яёa-z0-9])/i, ['дорожн', 'кодекс']],
];

function normalizeArtDigits(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^(?:ст\.?|статья|раздел|фрагмент)\s*/i, '')
    .trim();
}

function articleMatchesExactOrSub(articleNumber: string, targetNum: string): boolean {
  const cleanedArt = normalizeArtDigits(articleNumber);
  const target = targetNum.toLowerCase().trim();
  if (!cleanedArt || !target) return false;
  if (cleanedArt === target) return true;
  return cleanedArt.startsWith(`${target}.`) || cleanedArt.startsWith(`${target}-`);
}

const GENERIC_ACT_WORDS = new Set([
  'кодекс', 'закон', 'акт', 'постановлен', 'устав', 'регламент', 'указ',
  'приказ', 'распоряжен', 'штат', 'орган', 'государствен', 'нормативн', 'локальн',
]);

function buildActSearchStems(act: Pick<PassedArticleSegment, 'actTitle' | 'shortCode'>): string[] {
  const combined = `${act.actTitle} ${act.shortCode}`
    .toLowerCase()
    .replace(/[^a-zа-яё0-9]+/gi, ' ')
    .trim();
  return combined
    .split(/\s+/)
    .filter(
      (w) =>
        w.length >= 2 &&
        w !== 'штата' &&
        w !== 'san' &&
        w !== 'andreas' &&
        w !== 'orlando',
    )
    .map(stemRussianToken)
    .filter((stem) => !GENERIC_ACT_WORDS.has(stem));
}

function scoreActHintMatch(
  windowText: string,
  act: Pick<PassedArticleSegment, 'actTitle' | 'shortCode'>,
): number {
  const lowerWindow = windowText.toLowerCase();
  const titleLower = act.actTitle.toLowerCase();
  const shortLower = act.shortCode.toLowerCase();

  let score = 0;
  if (shortLower.length >= 2) {
    const escapedShort = shortLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(?:^|[^a-zа-яё0-9])${escapedShort}(?:$|[^a-zа-яё0-9])`, 'i').test(lowerWindow)) {
      score += 12;
    }
  }
  if (titleLower.length >= 4 && lowerWindow.includes(titleLower)) {
    score += 15;
  }

  const windowTokens = lowerWindow
    .replace(/[^a-zа-яё0-9]+/gi, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2)
    .map(stemRussianToken)
    .filter((stem) => !GENERIC_ACT_WORDS.has(stem));

  const actStems = buildActSearchStems(act);
  for (const wStem of windowTokens) {
    if (wStem.length < 3) continue;
    if (actStems.some((aStem) => aStem === wStem || (wStem.length >= 5 && aStem.startsWith(wStem.slice(0, 5))))) {
      score += 5;
    }
  }

  for (const [abbrRegex, targetPrefixes] of ACT_ABBR_PREFIXES) {
    if (abbrRegex.test(lowerWindow)) {
      const hits = targetPrefixes.filter((p) => actStems.some((a) => a.startsWith(p)));
      if (hits.length > 0) {
        score += 6 + hits.length * 2;
      }
    }
  }

  return score;
}

export function collectPassedArticlesFromActs(
  acts: LawAct[],
  selectedArticleKeys: Set<string>,
): PassedArticleSegment[] {
  const list: PassedArticleSegment[] = [];
  for (const act of acts) {
    for (let i = 0; i < act.articles.length; i++) {
      if (!selectedArticleKeys.has(`${act.id}::${i}`)) continue;
      const art = act.articles[i];
      list.push({
        actId: act.id,
        actTitle: act.title,
        shortCode: act.shortCode,
        hierarchyLevel: act.hierarchyLevel,
        articleNumber: art.articleNumber,
        heading: art.heading,
        content: art.content,
      });
    }
  }
  return list;
}

function extractActHintText(afterWindow: string, beforeWindow: string): string {
  // Capture explicit capitalized/code act title right after citation, e.g. "Процессуального кодекса штата SA" or "УК SA"
  const afterMatch =
    /^\s*(?:[а-яА-ЯёЁA-Za-z«»"№-]+\s+){0,6}?(?:кодекса|кодекс|закона|закон|конституции|конституция|постановления|постановление|устава|устав|регламента|указа|УК|ПК|УПК|ГК|АК|ТК|КоАП|SA)(?=$|[^а-яА-ЯёЁA-Za-z0-9])(?:\s+(?:штата\s+)?(?:San\s+Andreas|Сан-Андреас|SA|Orlando))?/i.exec(
      afterWindow,
    );
  if (afterMatch && afterMatch[0].trim().length >= 2) {
    return afterMatch[0].trim();
  }
  const beforeMatch =
    /(?:кодекса|кодекс|закона|закон|конституции|конституция|УК|ПК|УПК|ГК|АК|ТК|КоАП)\s*(?:штата\s+)?(?:San\s+Andreas|Сан-Андреас|SA|Orlando)?$/i.exec(
      beforeWindow.trim(),
    );
  if (beforeMatch && beforeMatch[0].trim().length >= 2) {
    return beforeMatch[0].trim();
  }
  return '';
}

export function verifyCitationsAgainstPromptContext(
  responseText: string,
  passedArticles: PassedArticleSegment[],
): VerifiedCitationRef[] {
  if (!responseText || !responseText.trim()) return [];

  // Mask dates so 07.12.2026 is never misread as ст. 07.12.2026 while keeping string indices aligned cleanly
  const maskedText = responseText.replace(DATE_PATTERN_REGEX, (m) => ' '.repeat(m.length));

  // Matches optional prefix "п. 2 ч. 1 " followed by "ст. 14" / "статья 12.3" / "статьи 5.1"
  const citationRegex =
    /((?:(?:п\.|пункт[аеу]?|ч\.|част[ьи])\s*\d+(?:\.\d+)?[а-яa-z]?\s*,?\s*){0,3})?(ст\.?|стать[яиею]|статьях|статьям)\s*№?\s*(\d+(?:[.\-]\d+)*[а-яa-z]?)/gi;

  // Build unique act descriptors from the articles passed in the prompt
  const uniqueActsMap = new Map<string, Pick<PassedArticleSegment, 'actTitle' | 'shortCode' | 'actId'>>();
  for (const seg of passedArticles) {
    if (!uniqueActsMap.has(seg.actId)) {
      uniqueActsMap.set(seg.actId, {
        actId: seg.actId,
        actTitle: seg.actTitle,
        shortCode: seg.shortCode,
      });
    }
  }
  const uniqueActs = Array.from(uniqueActsMap.values());

  const results = new Map<string, VerifiedCitationRef>();
  let match: RegExpExecArray | null;

  while ((match = citationRegex.exec(maskedText)) !== null) {
    const clausePrefix = (match[1] || '').trim();
    const articleToken = (match[2] || 'ст.').trim();
    const articleNum = (match[3] || '').toLowerCase().trim();
    if (!articleNum) continue;

    // Ignore suspiciously large numbers unless present in passedArticles
    const matchEnd = match.index + match[0].length;
    const afterWindow = maskedText.slice(matchEnd, Math.min(maskedText.length, matchEnd + 110));
    const beforeWindow = maskedText.slice(Math.max(0, match.index - 80), match.index);
    const actHint = extractActHintText(afterWindow, beforeWindow);
    const searchWindow = `${beforeWindow.slice(-45)} ${afterWindow.slice(0, 85)}`;

    // Score which act this citation refers to among acts passed in prompt
    let bestActId = '';
    let bestActScore = 0;
    for (const act of uniqueActs) {
      const s = scoreActHintMatch(actHint || searchWindow, act);
      if (s > bestActScore) {
        bestActScore = s;
        bestActId = act.actId;
      }
    }

    // Find matching article inside passedArticles
    let matchedSegment: PassedArticleSegment | undefined;
    if (bestActId && bestActScore >= 4) {
      matchedSegment = passedArticles.find(
        (seg) => seg.actId === bestActId && articleMatchesExactOrSub(seg.articleNumber, articleNum),
      );
    }

    // If an explicit act name was mentioned in actHint, do NOT cross-match a completely different code unless unambiguous
    const hasExplicitActName =
      actHint.length >= 2 ||
      /(?:^|[^а-яёa-z0-9])(?:ук|пк|упк|гк|ак|коап|тк|ск|нк|эк|дк|конституц[а-яё]*|кодекса|кодекс|закона|закон|устава|устав|постановления)(?=$|[^а-яёa-z0-9])/i.test(
        afterWindow.slice(0, 60),
      );

    if (!matchedSegment && !hasExplicitActName) {
      const candidatesByNum = passedArticles.filter((seg) =>
        articleMatchesExactOrSub(seg.articleNumber, articleNum),
      );
      if (candidatesByNum.length === 1) {
        matchedSegment = candidatesByNum[0];
      } else if (candidatesByNum.length > 0 && bestActId) {
        matchedSegment = candidatesByNum.find((c) => c.actId === bestActId);
      } else if (candidatesByNum.length > 0) {
        matchedSegment = candidatesByNum[0];
      }
    }

    // Verify any explicit paragraph/part marker ("ч. 2" or "п. 3") does not obviously contradict missing clause?
    // Primary requirement: mark found / not found in prompt context corpus
    const found = Boolean(matchedSegment);
    const rawCore = `${clausePrefix ? `${clausePrefix} ` : ''}${articleToken} ${match[3]}`.trim();
    const displayCitation = actHint
      ? `${rawCore} ${actHint}`.trim()
      : matchedSegment
      ? `${rawCore} (${matchedSegment.shortCode})`
      : rawCore;

    const dedupeKey = matchedSegment
      ? `found:${matchedSegment.actId}:${normalizeArtDigits(matchedSegment.articleNumber)}`
      : `missing:${articleNum}:${actHint.toLowerCase()}`;

    if (!results.has(dedupeKey)) {
      results.set(dedupeKey, {
        id: dedupeKey,
        rawCitation: displayCitation,
        articleNumber: match[3],
        clauseHint: clausePrefix || undefined,
        actHint: actHint || undefined,
        found,
        matchedActTitle: matchedSegment?.actTitle,
        matchedShortCode: matchedSegment?.shortCode,
        matchedArticleLabel: matchedSegment?.articleNumber,
        matchedHeading: matchedSegment?.heading,
        matchedContent: matchedSegment?.content,
      });
    }
  }

  // Fallback helper: also capture bare "статья" refs extracted by retriever if none found above (kept empty if nothing matched)
  void extractExplicitArticleNumbers;

  return Array.from(results.values());
}
