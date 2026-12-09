import {
  EDITION_STATUS_LABELS,
  HIERARCHY_LABELS,
  type LawAct,
  type MatchedArticleRef,
} from '../types/legal';
import type { PassedArticleSegment } from './citationVerifier';

export const DEFAULT_RETRIEVAL_CONTEXT_CHARS = 52_000;

export interface LegalContextResult {
  contextText: string;
  usedFullCorpus: boolean;
  includedActTitles: string[];
  matchedRefs: MatchedArticleRef[];
  selectedArticles: PassedArticleSegment[];
  warnings: string[];
  totalCorpusChars: number;
}

const STOP_WORDS = new Set([
  'что', 'как', 'для', 'при', 'или', 'без', 'под', 'над', 'про', 'его', 'она',
  'они', 'было', 'быть', 'если', 'тоже', 'либо', 'также', 'через', 'после',
  'между', 'который', 'которая', 'которые', 'этого', 'этой', 'штата', 'сервер',
  'дело', 'суд', 'лица', 'лицо', 'статья', 'статьи', 'статьей', 'статьям',
  'кодекс', 'закон', 'пункт', 'часть', 'глава', 'раздел', 'нормы', 'норма',
]);

// Strip common Russian inflectional endings cleanly while preserving root and numeric tokens
const RU_ENDINGS_REGEX =
  /(?:иями|ями|ами|ость|еств|ств|ого|ему|ому|ыми|ими|ать|ять|ить|еть|уть|овать|евать|ировать|ться|лись|лась|лось|ется|ются|ится|ятся|ный|ная|ное|ные|ного|ному|ным|ном|ской|ская|ское|ские|ского|скому|ским|ском|ием|ою|ею|ие|ые|ой|ей|ий|ый|ая|яя|ое|ее|ов|ев|ей|ам|ям|ах|ях|ом|ем|им|ым|у|ю|а|я|е|и|ы|о)$/i;

export function stemRussianToken(token: string): string {
  const lower = token.toLowerCase();
  if (/^\d/.test(lower) || lower.length <= 4) return lower;
  const stripped = lower.replace(RU_ENDINGS_REGEX, '');
  if (stripped.length >= 4) return stripped;
  return lower.slice(0, Math.max(4, lower.length - 2));
}

export function tokenizeRussianLegalQuery(text: string): string[] {
  const cleaned = text
    .toLowerCase()
    .replace(/[^a-zа-яё0-9.\-]+/gi, ' ')
    .trim();

  if (!cleaned) return [];

  const tokens = cleaned
    .split(/\s+/)
    .map((t) => t.replace(/^\.+|\.+$/g, ''))
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));

  return tokens;
}

function tokenizeToStems(text: string): string[] {
  return tokenizeRussianLegalQuery(text).map(stemRussianToken);
}

// Avoid treating calendar dates (e.g. 07.12.2026) as article numbers
const DATE_PATTERN_REGEX = /\b\d{1,2}\.\d{1,2}\.\d{2,4}\b/g;

export function extractExplicitArticleNumbers(text: string): string[] {
  const withoutDates = text.replace(DATE_PATTERN_REGEX, ' ');
  const found = new Set<string>();

  // Explicit "ст. 12.3", "статья 14", "статьи 5.1", "ст. 7а"
  const explicitRegex = /(?:ст\.?|стать[яиею]|статьях|статьям)\s*№?\s*(\d+(?:[.\-]\d+)*[а-яa-z]?)/gi;
  let match: RegExpExecArray | null;
  while ((match = explicitRegex.exec(withoutDates)) !== null) {
    if (match[1]) found.add(match[1].toLowerCase());
  }

  // Also capture dotted code numbers like "12.3" or "2.1.4" (common in SA codes)
  const dottedRegex = /\b(\d+\.\d+(?:\.\d+)*[а-яa-z]?)\b/gi;
  while ((match = dottedRegex.exec(withoutDates)) !== null) {
    if (match[1]) found.add(match[1].toLowerCase());
  }

  return Array.from(found);
}

function articleMatchesNumber(articleNumber: string, targetNum: string): boolean {
  const cleanedArt = articleNumber
    .toLowerCase()
    .replace(/^(?:ст\.?|статья|раздел|фрагмент)\s*/i, '')
    .trim();
  const target = targetNum.toLowerCase().trim();
  if (!cleanedArt || !target) return false;
  if (cleanedArt === target) return true;
  // Exact prefix segment check (e.g. "12" matches "12" or "12.1", NOT "112" or "2.12")
  return (
    cleanedArt.startsWith(`${target}.`) ||
    cleanedArt.startsWith(`${target}-`) ||
    cleanedArt === target
  );
}

function compareActsDeterministic(a: LawAct, b: LawAct): number {
  if (a.hierarchyLevel !== b.hierarchyLevel) {
    return a.hierarchyLevel - b.hierarchyLevel;
  }
  return a.id.localeCompare(b.id);
}

function buildStemFrequencyMap(stems: string[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const s of stems) {
    map.set(s, (map.get(s) || 0) + 1);
  }
  return map;
}

export function buildLegalContext(
  acts: LawAct[],
  queryText: string,
  options?: { maxContextChars?: number; includeArchived?: boolean },
): LegalContextResult {
  const maxContextChars = Math.max(
    4_000,
    options?.maxContextChars ?? DEFAULT_RETRIEVAL_CONTEXT_CHARS,
  );
  const includeArchived = options?.includeArchived ?? false;

  // Deterministic order: hierarchyLevel ASC, then id ASC (for Gemini implicit caching stability)
  const sortedActs = [...acts].sort(compareActsDeterministic);
  const warnings: string[] = [];

  if (sortedActs.length === 0) {
    return {
      contextText:
        'НОРМАТИВНО-ПРАВОВАЯ БАЗА ПУСТА. Ни один акт штата San Andreas (Orlando) ещё не загружен.',
      usedFullCorpus: false,
      includedActTitles: [],
      matchedRefs: [],
      selectedArticles: [],
      warnings: ['В базе НПА отсутствуют загруженные нормативные акты.'],
      totalCorpusChars: 0,
    };
  }

  const unverifiedActs = sortedActs.filter((a) => a.editionStatus === 'unverified');
  if (unverifiedActs.length > 0) {
    warnings.push(
      `У следующих актов актуальность редакции не подтверждена: ${unverifiedActs.map((a) => a.title).join(', ')}.`,
    );
  }

  const archivedActs = sortedActs.filter((a) => a.editionStatus === 'archived');
  const candidateActs = includeArchived
    ? sortedActs
    : sortedActs.filter((a) => a.editionStatus !== 'archived');

  if (candidateActs.length === 0 && archivedActs.length > 0) {
    warnings.push('В базе загружены только устаревшие (архивные) редакции актов.');
  }

  const activePool = candidateActs.length > 0 ? candidateActs : sortedActs;
  const totalCorpusChars = activePool.reduce((sum, act) => sum + act.fullText.length, 0);

  // Stable registry header in deterministic order (never includes query-dependent data)
  const registryLines = sortedActs.map((act) => {
    const hierarchy = HIERARCHY_LABELS[act.hierarchyLevel] || `Ступень ${act.hierarchyLevel}`;
    const status = EDITION_STATUS_LABELS[act.editionStatus];
    const articlePreview = act.articles
      .slice(0, 35)
      .map((art) => art.articleNumber)
      .join(', ');
    return `- ${act.title} [${act.shortCode}] | Иерархия: ${hierarchy} | Редакция: ${act.editionDate} | Статус: ${status} | Статей: ${act.articleCount}${articlePreview ? ` (${articlePreview}${act.articles.length > 35 ? ', ...' : ''})` : ''}`;
  });

  const registryBlock = `=== РЕЕСТР ЗАГРУЖЕННЫХ НПА ШТАТА SAN ANDREAS (ORLANDO) ===\n${registryLines.join('\n')}`;

  // Prepare article corpus for BM25-style retrieval + mandatory ref & cross-ref resolution
  interface ArticleEntry {
    act: LawAct;
    articleIndex: number;
    headingStems: Map<string, number>;
    bodyStems: Map<string, number>;
    docLength: number;
    actMatchesQuery: boolean;
  }

  const queryLower = queryText.toLowerCase();
  const queryStems = Array.from(new Set(tokenizeToStems(queryText)));
  const explicitNumbers = extractExplicitArticleNumbers(queryText);

  const entries: ArticleEntry[] = [];
  const docFreq = new Map<string, number>();
  let totalDocLength = 0;

  for (const act of activePool) {
    const actMatchesQuery =
      (act.shortCode.length >= 2 && queryLower.includes(act.shortCode.toLowerCase())) ||
      (act.title.length >= 3 && queryLower.includes(act.title.toLowerCase()));

    for (let i = 0; i < act.articles.length; i++) {
      const art = act.articles[i];
      const hStemsList = tokenizeToStems(art.heading);
      const bStemsList = tokenizeToStems(art.content);
      const headingStems = buildStemFrequencyMap(hStemsList);
      const bodyStems = buildStemFrequencyMap(bStemsList);
      const docLength = Math.max(1, hStemsList.length * 2 + bStemsList.length);
      totalDocLength += docLength;

      const uniqueInDoc = new Set<string>([...headingStems.keys(), ...bodyStems.keys()]);
      for (const term of uniqueInDoc) {
        docFreq.set(term, (docFreq.get(term) || 0) + 1);
      }

      entries.push({
        act,
        articleIndex: i,
        headingStems,
        bodyStems,
        docLength,
        actMatchesQuery,
      });
    }
  }

  if (entries.length === 0) {
    return {
      contextText: registryBlock,
      usedFullCorpus: false,
      includedActTitles: [],
      matchedRefs: [],
      selectedArticles: [],
      warnings,
      totalCorpusChars,
    };
  }

  const totalDocs = entries.length;
  const avgDocLength = Math.max(1, totalDocLength / totalDocs);
  const k1 = 1.5;
  const b = 0.75;

  // Step 1: Identify explicitly requested articles
  const mandatoryKeys = new Set<string>();
  const crossRefKeys = new Set<string>();
  const keyOf = (actId: string, idx: number) => `${actId}::${idx}`;

  if (explicitNumbers.length > 0) {
    const anyActNamedInQuery = activePool.some(
      (a) =>
        (a.shortCode.length >= 2 && queryLower.includes(a.shortCode.toLowerCase())) ||
        (a.title.length >= 3 && queryLower.includes(a.title.toLowerCase())),
    );

    for (const entry of entries) {
      const art = entry.act.articles[entry.articleIndex];
      const matchedExplicit = explicitNumbers.some((num) =>
        articleMatchesNumber(art.articleNumber, num),
      );
      if (matchedExplicit && (!anyActNamedInQuery || entry.actMatchesQuery)) {
        mandatoryKeys.add(keyOf(entry.act.id, entry.articleIndex));
      }
    }

    // Fallback if named act didn't have that article number: allow matching in other acts
    if (mandatoryKeys.size === 0) {
      for (const entry of entries) {
        const art = entry.act.articles[entry.articleIndex];
        if (explicitNumbers.some((num) => articleMatchesNumber(art.articleNumber, num))) {
          mandatoryKeys.add(keyOf(entry.act.id, entry.articleIndex));
        }
      }
    }
  }

  // Step 2: 1-hop cross-reference extraction ("см. ст. N", "согласно ст. N", "ст. N") from mandatory articles
  if (mandatoryKeys.size > 0) {
    for (const entry of entries) {
      if (!mandatoryKeys.has(keyOf(entry.act.id, entry.articleIndex))) continue;
      const refsInBody = extractExplicitArticleNumbers(entry.act.articles[entry.articleIndex].content);
      if (refsInBody.length === 0) continue;

      for (const candidate of entries) {
        // Prefer same-act cross-references first (e.g. "см. ст. 15" inside the same code)
        if (candidate.act.id !== entry.act.id) continue;
        const candKey = keyOf(candidate.act.id, candidate.articleIndex);
        if (mandatoryKeys.has(candKey)) continue;
        const candArtNum = candidate.act.articles[candidate.articleIndex].articleNumber;
        if (refsInBody.some((r) => articleMatchesNumber(candArtNum, r))) {
          crossRefKeys.add(candKey);
        }
      }
    }
  }

  interface ScoredSegment {
    act: LawAct;
    articleIndex: number;
    score: number;
    tierPriority: number; // 2 = explicit mandatory, 1 = 1-hop cross-ref, 0 = BM25 ranked
  }

  const scored: ScoredSegment[] = entries.map((entry) => {
    const key = keyOf(entry.act.id, entry.articleIndex);
    const art = entry.act.articles[entry.articleIndex];
    const isMandatory = mandatoryKeys.has(key);
    const isCrossRef = crossRefKeys.has(key);

    // BM25-like lexical score with elevated heading weight (2.5x) and IDF rarity weighting
    let bm25Score = 0;
    for (const stem of queryStems) {
      const df = docFreq.get(stem) || 0;
      if (df === 0) continue;
      const idf = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5));
      const hTf = entry.headingStems.get(stem) || 0;
      const bTf = entry.bodyStems.get(stem) || 0;
      const weightedTf = hTf * 2.5 + bTf;
      if (weightedTf > 0) {
        const tfNorm =
          (weightedTf * (k1 + 1)) /
          (weightedTf + k1 * (1 - b + b * (entry.docLength / avgDocLength)));
        bm25Score += idf * tfNorm;
      }
    }

    const hierarchyBonus = (9 - entry.act.hierarchyLevel) * 1.25;
    const actBonus = entry.actMatchesQuery ? 3.5 : 0;
    const generalProvisionBonus =
      entry.articleIndex < 2 && entry.act.hierarchyLevel <= 3 ? 1.5 : 0;

    // Give explicit & cross-ref articles a strong positive score so score metadata is informative
    const explicitBonus = isMandatory ? 100 : isCrossRef ? 50 : 0;
    const refInTextBonus = explicitNumbers.some(
      (num) =>
        art.content.toLowerCase().includes(`ст. ${num}`) ||
        art.content.toLowerCase().includes(`статья ${num}`),
    )
      ? 4
      : 0;

    const totalScore =
      explicitBonus +
      bm25Score * 5 +
      hierarchyBonus +
      actBonus +
      generalProvisionBonus +
      refInTextBonus;

    return {
      act: entry.act,
      articleIndex: entry.articleIndex,
      score: totalScore,
      tierPriority: isMandatory ? 2 : isCrossRef ? 1 : 0,
    };
  });

  scored.sort((a, b) => {
    if (a.tierPriority !== b.tierPriority) return b.tierPriority - a.tierPriority;
    if (Math.abs(b.score - a.score) > 1e-6) return b.score - a.score;
    const actCmp = compareActsDeterministic(a.act, b.act);
    if (actCmp !== 0) return actCmp;
    return a.articleIndex - b.articleIndex;
  });

  const selectedByAct = new Map<string, Set<number>>();
  const matchedRefs: MatchedArticleRef[] = [];
  let usedChars = registryBlock.length;

  for (const item of scored) {
    const art = item.act.articles[item.articleIndex];
    const additionSize = art.content.length + 90;

    if (usedChars + additionSize > maxContextChars) {
      // Always try to fit at least partial slice of an explicit mandatory article if nothing else was added yet
      if (item.tierPriority === 2 && matchedRefs.length === 0 && maxContextChars - usedChars > 400) {
        if (!selectedByAct.has(item.act.id)) {
          selectedByAct.set(item.act.id, new Set());
        }
        selectedByAct.get(item.act.id)!.add(item.articleIndex);
        usedChars = maxContextChars;
        matchedRefs.push({
          actTitle: item.act.title,
          shortCode: item.act.shortCode,
          articleNumber: art.articleNumber,
          heading: art.heading,
          score: Math.round(item.score * 10) / 10,
        });
        break;
      }
      if (item.tierPriority === 0 && matchedRefs.length >= 6) break;
      continue;
    }

    if (!selectedByAct.has(item.act.id)) {
      selectedByAct.set(item.act.id, new Set());
    }
    const set = selectedByAct.get(item.act.id)!;
    if (!set.has(item.articleIndex)) {
      set.add(item.articleIndex);
      usedChars += additionSize;
      matchedRefs.push({
        actTitle: item.act.title,
        shortCode: item.act.shortCode,
        articleNumber: art.articleNumber,
        heading: art.heading,
        score: Math.round(item.score * 10) / 10,
      });
    }
  }

  // Output excerpts strictly in deterministic act order (hierarchy ASC, id ASC) and article index ASC
  const excerpts: string[] = [];
  const includedActTitles: string[] = [];
  const selectedArticles: PassedArticleSegment[] = [];

  for (const act of activePool) {
    const indices = selectedByAct.get(act.id);
    if (!indices || indices.size === 0) continue;
    includedActTitles.push(act.title);
    const ordered = Array.from(indices).sort((a, b) => a - b);
    const status = EDITION_STATUS_LABELS[act.editionStatus];
    const hierarchy = HIERARCHY_LABELS[act.hierarchyLevel] || `Ступень ${act.hierarchyLevel}`;
    const body = ordered
      .map((idx) => {
        const art = act.articles[idx];
        selectedArticles.push({
          actId: act.id,
          actTitle: act.title,
          shortCode: act.shortCode,
          hierarchyLevel: act.hierarchyLevel,
          articleNumber: art.articleNumber,
          heading: art.heading,
          content: art.content,
        });
        return art.content;
      })
      .join('\n\n---\n\n');
    excerpts.push(
      `\n=== ВЫДЕРЖКИ ИЗ АКТА: ${act.title} (${act.shortCode}) ===\nЮридическая сила: ${hierarchy} | Редакция: ${act.editionDate} | Статус: ${status}\n${body}`,
    );
  }

  return {
    contextText: `${registryBlock}\n${excerpts.join('\n')}`,
    usedFullCorpus: false,
    includedActTitles,
    matchedRefs: matchedRefs.slice(0, 15),
    selectedArticles,
    warnings,
    totalCorpusChars,
  };
}
