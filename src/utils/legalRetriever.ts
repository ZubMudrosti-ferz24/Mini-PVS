import {
  EDITION_STATUS_LABELS,
  HIERARCHY_LABELS,
  type LawAct,
  type MatchedArticleRef,
} from '../types/legal';

export interface LegalContextResult {
  contextText: string;
  usedFullCorpus: boolean;
  includedActTitles: string[];
  matchedRefs: MatchedArticleRef[];
  warnings: string[];
  totalCorpusChars: number;
}

const STOP_WORDS = new Set([
  'что', 'как', 'для', 'при', 'или', 'без', 'под', 'над', 'про', 'его', 'она',
  'они', 'было', 'быть', 'если', 'тоже', 'либо', 'также', 'через', 'после',
  'между', 'который', 'которая', 'которые', 'этого', 'этой', 'штата', 'сервер',
  'дело', 'суд', 'лица', 'лицо', 'статья', 'статьи', 'кодекс', 'закон',
]);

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

  return Array.from(new Set(tokens));
}

function extractArticleNumbers(text: string): string[] {
  const matches = text.match(/\b\d+(?:\.\d+)*\b/g) || [];
  return Array.from(new Set(matches));
}

function stemRussianToken(token: string): string {
  if (/^\d/.test(token)) return token;
  if (token.length <= 4) return token;
  return token.slice(0, Math.max(4, token.length - 2));
}

export function buildLegalContext(
  acts: LawAct[],
  queryText: string,
  options?: { maxContextChars?: number; includeArchived?: boolean },
): LegalContextResult {
  const maxContextChars = options?.maxContextChars ?? 160_000;
  const includeArchived = options?.includeArchived ?? false;

  const sortedActs = [...acts].sort((a, b) => a.hierarchyLevel - b.hierarchyLevel);
  const warnings: string[] = [];

  if (sortedActs.length === 0) {
    return {
      contextText: 'НОРМАТИВНО-ПРАВОВАЯ БАЗА ПУСТА. Ни один акт штата San Andreas (Orlando) ещё не загружен.',
      usedFullCorpus: false,
      includedActTitles: [],
      matchedRefs: [],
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

  // Always build the complete registry header so the analyst knows every loaded act & edition
  const registryLines = sortedActs.map((act) => {
    const hierarchy = HIERARCHY_LABELS[act.hierarchyLevel] || `Ступень ${act.hierarchyLevel}`;
    const status = EDITION_STATUS_LABELS[act.editionStatus];
    const articlePreview = act.articles
      .slice(0, 40)
      .map((art) => art.articleNumber)
      .join(', ');
    return `- ${act.title} [${act.shortCode}] | Иерархия: ${hierarchy} | Редакция: ${act.editionDate} | Статус: ${status} | Статей: ${act.articleCount}${articlePreview ? ` (${articlePreview}${act.articles.length > 40 ? ', ...' : ''})` : ''}`;
  });

  const registryBlock = `=== РЕЕСТР ЗАГРУЖЕННЫХ НПА ШТАТА SAN ANDREAS (ORLANDO) ===\n${registryLines.join('\n')}`;

  if (totalCorpusChars <= maxContextChars) {
    const fullTexts = activePool.map((act) => {
      const status = EDITION_STATUS_LABELS[act.editionStatus];
      const hierarchy = HIERARCHY_LABELS[act.hierarchyLevel] || `Ступень ${act.hierarchyLevel}`;
      return [
        `\n=== АКТ: ${act.title} (${act.shortCode}) ===`,
        `Юридическая сила: ${hierarchy} | Редакция: ${act.editionDate} | Статус: ${status}`,
        act.fullText,
      ].join('\n');
    });

    const matchedRefs: MatchedArticleRef[] = activePool.slice(0, 6).flatMap((act) =>
      act.articles.slice(0, 2).map((art) => ({
        actTitle: act.title,
        shortCode: act.shortCode,
        articleNumber: art.articleNumber,
        heading: art.heading,
        score: 1,
      })),
    );

    return {
      contextText: `${registryBlock}\n${fullTexts.join('\n')}`,
      usedFullCorpus: true,
      includedActTitles: activePool.map((a) => a.title),
      matchedRefs,
      warnings,
      totalCorpusChars,
    };
  }

  // Selective retrieval mode for large legislation corpora
  const tokens = tokenizeRussianLegalQuery(queryText);
  const stems = tokens.map(stemRussianToken);
  const explicitNumbers = extractArticleNumbers(queryText);

  interface ScoredSegment {
    act: LawAct;
    articleIndex: number;
    score: number;
  }

  const scored: ScoredSegment[] = [];

  for (const act of activePool) {
    const actMatchesName =
      queryText.toLowerCase().includes(act.shortCode.toLowerCase()) ||
      queryText.toLowerCase().includes(act.title.toLowerCase());
    const hierarchyBonus = (9 - act.hierarchyLevel) * 1.5;

    for (let i = 0; i < act.articles.length; i++) {
      const art = act.articles[i];
      const hayHeading = art.heading.toLowerCase();
      const hayNum = art.articleNumber.toLowerCase();
      const hayContent = art.content.toLowerCase();

      let score = hierarchyBonus + (actMatchesName ? 6 : 0);

      for (const num of explicitNumbers) {
        if (hayNum.includes(num)) {
          score += 22;
        } else if (hayContent.includes(`ст. ${num}`) || hayContent.includes(`статья ${num}`)) {
          score += 8;
        }
      }

      for (const stem of stems) {
        if (hayHeading.includes(stem)) score += 6;
        if (hayContent.includes(stem)) score += 3;
      }

      // Always keep Article 1 / general provisions of Constitution, Constitutional Laws & Codes lightly weighted
      if (i < 2 && act.hierarchyLevel <= 3) {
        score += 4;
      }

      scored.push({ act, articleIndex: i, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);

  const selectedByAct = new Map<string, Set<number>>();
  const matchedRefs: MatchedArticleRef[] = [];
  let usedChars = registryBlock.length;

  for (const item of scored) {
    const art = item.act.articles[item.articleIndex];
    const additionSize = art.content.length + 80;
    if (usedChars + additionSize > maxContextChars) {
      if (matchedRefs.length >= 8) break;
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

  const excerpts: string[] = [];
  const includedActTitles: string[] = [];

  for (const act of activePool) {
    const indices = selectedByAct.get(act.id);
    if (!indices || indices.size === 0) continue;
    includedActTitles.push(act.title);
    const ordered = Array.from(indices).sort((a, b) => a - b);
    const status = EDITION_STATUS_LABELS[act.editionStatus];
    const hierarchy = HIERARCHY_LABELS[act.hierarchyLevel] || `Ступень ${act.hierarchyLevel}`;
    const body = ordered.map((idx) => act.articles[idx].content).join('\n\n---\n\n');
    excerpts.push(
      `\n=== ВЫДЕРЖКИ ИЗ АКТА: ${act.title} (${act.shortCode}) ===\nЮридическая сила: ${hierarchy} | Редакция: ${act.editionDate} | Статус: ${status}\n${body}`,
    );
  }

  return {
    contextText: `${registryBlock}\n${excerpts.join('\n')}`,
    usedFullCorpus: false,
    includedActTitles,
    matchedRefs: matchedRefs.slice(0, 12),
    warnings,
    totalCorpusChars,
  };
}
