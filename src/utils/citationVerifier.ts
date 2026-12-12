import type { CitationStatus, LawAct, VerifiedCitationRef } from '../types/legal';
import { extractExplicitArticleNumbers, stemRussianToken } from './legalRetriever';
import { checkClauseInSegment, matchQuoteInArticle, parseClauseHint } from './normRef';

export interface PassedArticleSegment {
  actId: string;
  actTitle: string;
  shortCode: string;
  hierarchyLevel: number;
  articleNumber: string;
  heading: string;
  /** Текст статьи, который реально был показан модели (при частичной подаче — только показанная часть). */
  content: string;
  /** Устойчивый идентификатор нормы, как в этикетке промпта, например «ПК SA:ст.12». */
  normId?: string;
  /** Статья подана не полностью. */
  partial?: boolean;
  repealed?: boolean;
  /** Размеченные части/пункты полной статьи (для проверки «ч. 2 ст. 12»). */
  parts?: import('../types/legal').ArticlePart[];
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

function articleMatchesExact(articleNumber: string, targetNum: string): boolean {
  const cleanedArt = normalizeArtDigits(articleNumber);
  const target = targetNum.toLowerCase().trim();
  return Boolean(cleanedArt && target && cleanedArt === target);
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
  // Неизвестная аббревиатура акта сразу после номера статьи тоже считается явным указанием акта.
  // Иначе ссылка «ст. 12 КЗоСС» могла ошибочно совпасть с единственной ст. 12 другого переданного кодекса.
  const codeMatch = /^\s*([A-ZА-ЯЁ][A-ZА-ЯЁa-zа-яё0-9._-]{1,15})(?=$|[\s.,;:])/u.exec(afterWindow);
  if (codeMatch) {
    const code = codeMatch[1];
    const uppercaseCount = (code.match(/[A-ZА-ЯЁ]/g) || []).length;
    if (uppercaseCount >= 2 || /[0-9._-]/.test(code)) return code;
  }
  const beforeMatch =
    /(?:кодекса|кодекс|закона|закон|конституции|конституция|УК|ПК|УПК|ГК|АК|ТК|КоАП)\s*(?:штата\s+)?(?:San\s+Andreas|Сан-Андреас|SA|Orlando)?$/i.exec(
      beforeWindow.trim(),
    );
  if (beforeMatch && beforeMatch[0].trim().length >= 2) {
    return beforeMatch[0].trim();
  }
  const codeBeforeMatch = /(?:^|[\s,;:])([A-ZА-ЯЁ][A-ZА-ЯЁa-zа-яё0-9._-]{1,15})\s*$/u.exec(beforeWindow);
  if (codeBeforeMatch) {
    const code = codeBeforeMatch[1];
    const uppercaseCount = (code.match(/[A-ZА-ЯЁ]/g) || []).length;
    if (uppercaseCount >= 2 || /[0-9._-]/.test(code)) return code;
  }
  return '';
}

export interface VerifyCitationsOptions {
  /** Вся активная база: нужна, чтобы отличить «статьи нет в базе» от «статья есть, но модели не выдавалась». */
  allArticles?: PassedArticleSegment[];
}

const PROBLEM_STATUSES: ReadonlySet<CitationStatus> = new Set<CitationStatus>([
  'quote_mismatch',
  'not_in_prompt',
  'part_missing',
  'repealed',
  'ambiguous',
  'missing',
]);

export function isProblemCitation(ref: Pick<VerifiedCitationRef, 'status' | 'found'>): boolean {
  if (ref.status) return PROBLEM_STATUSES.has(ref.status);
  return !ref.found;
}

export function hasCitationProblems(refs: VerifiedCitationRef[]): boolean {
  return refs.some(isProblemCitation);
}

// «Цитата: «текст»» сразу после ссылки на норму (до следующей ссылки)
const QUOTE_AFTER_CITATION_REGEX = /Цитата\s*:\s*[«\"“]([\s\S]{4,900}?)[»\"”]/i;

function mergeRefs(existing: VerifiedCitationRef, incoming: VerifiedCitationRef): VerifiedCitationRef {
  const exProblem = isProblemCitation(existing);
  const inProblem = isProblemCitation(incoming);
  if (exProblem && !inProblem) return existing;
  if (!exProblem && inProblem) return incoming;
  if (exProblem && inProblem) return existing;
  // обе без проблем: предпочитаем «дословно подтверждена»
  if (incoming.status === 'verbatim' && existing.status !== 'verbatim') return incoming;
  return existing;
}

export function verifyCitationsAgainstPromptContext(
  responseText: string,
  passedArticles: PassedArticleSegment[],
  options?: VerifyCitationsOptions,
): VerifiedCitationRef[] {
  if (!responseText || !responseText.trim()) return [];

  // Mask dates so 07.12.2026 is never misread as ст. 07.12.2026 while keeping string indices aligned cleanly
  const maskedText = responseText.replace(DATE_PATTERN_REGEX, (m) => ' '.repeat(m.length));

  // Matches optional prefix "п. 2 ч. 1 " followed by "ст. 14" / "статья 12.3" / "статьи 5.1"
  const citationRegexSource =
    /((?:(?:п\.|пункт[аеу]?|ч\.|част[ьи])\s*[«\"']?\s*[\dа-яa-z]+(?:\.\d+)*\s*[»\"']?\s*,?\s*){0,3})?(ст\.?|стать[яиею]|статьях|статьям|п\.|пункт[аеу]?)\s*№?\s*(\d+(?:[.\-]\d+)*[а-яa-z]?)/gi;
  const citationRegex = new RegExp(citationRegexSource.source, 'gi');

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

    const matchEnd = match.index + match[0].length;
    const afterWindow = maskedText.slice(matchEnd, Math.min(maskedText.length, matchEnd + 110));
    const beforeWindow = maskedText.slice(Math.max(0, match.index - 80), match.index);
    const actHint = extractActHintText(afterWindow, beforeWindow);

    // Score which act this citation refers to among acts passed in prompt
    let bestActId = '';
    let bestActScore = 0;
    for (const act of uniqueActs) {
      const s = actHint ? scoreActHintMatch(actHint, act) : 0;
      if (s > bestActScore) {
        bestActScore = s;
        bestActId = act.actId;
      }
    }

    // Find matching article inside passedArticles
    let matchedSegment: PassedArticleSegment | undefined;
    let ambiguous = false;
    if (bestActId && bestActScore >= 4) {
      matchedSegment = passedArticles.find(
        (seg) => seg.actId === bestActId && articleMatchesExact(seg.articleNumber, articleNum),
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
        articleMatchesExact(seg.articleNumber, articleNum),
      );
      if (candidatesByNum.length === 1) {
        matchedSegment = candidatesByNum[0];
      } else if (candidatesByNum.length > 1) {
        // Раньше брался первый попавшийся акт. Теперь: если акт не определён, ссылка считается неоднозначной.
        const byAct = bestActId && bestActScore >= 4
          ? candidatesByNum.find((c) => c.actId === bestActId)
          : undefined;
        if (byAct) matchedSegment = byAct;
        else ambiguous = true;
      }
    }

    const found = Boolean(matchedSegment);
    const rawCore = `${clausePrefix ? `${clausePrefix} ` : ''}${articleToken} ${match[3]}`.trim();
    const displayCitation = actHint
      ? `${rawCore} ${actHint}`.trim()
      : matchedSegment
      ? `${rawCore} (${matchedSegment.shortCode})`
      : rawCore;

    // Цитата сразу после ссылки (до следующей ссылки)
    let quote: string | undefined;
    {
      const peek = new RegExp(citationRegexSource.source, 'gi');
      peek.lastIndex = matchEnd;
      const next = peek.exec(maskedText);
      const limit = next ? next.index : Math.min(responseText.length, matchEnd + 900);
      const windowText = responseText.slice(matchEnd, Math.max(matchEnd, limit));
      const q = QUOTE_AFTER_CITATION_REGEX.exec(windowText);
      if (q) quote = q[1].trim();
    }

    let status: CitationStatus;
    let statusNote: string | undefined;

    if (matchedSegment) {
      status = 'confirmed';
      const hint = parseClauseHint(clausePrefix);
      const clauseCheck = checkClauseInSegment(matchedSegment, hint);
      if (matchedSegment.repealed) {
        status = 'repealed';
        statusNote = 'Статья помечена как утратившая силу: применять её нельзя.';
      } else if (clauseCheck === 'no') {
        status = 'part_missing';
        statusNote = `В статье не найдены указанные ${clausePrefix}.`;
      }
      if (quote) {
        const kind = matchQuoteInArticle(quote, matchedSegment.content);
        if (kind === 'exact') {
          if (status === 'confirmed') status = 'verbatim';
        } else {
          status = 'quote_mismatch';
          statusNote =
            kind === 'near'
              ? 'Цитата похожа на текст статьи, но не совпадает дословно (перефразирование).'
              : matchedSegment.partial
              ? 'Цитаты нет в показанной части статьи (статья подана частично).'
              : 'Такой цитаты в тексте статьи нет.';
        }
      }
    } else if (ambiguous) {
      status = 'ambiguous';
      statusNote = 'Акт не указан, а статья с таким номером есть в нескольких актах. Укажите акт.';
    } else if (options?.allArticles) {
      // Акт ищем среди ВСЕХ актов базы (а не только среди тех, что выданы модели)
      let restrictToAct = bestActId && bestActScore >= 4 ? bestActId : '';
      if (!restrictToAct) {
        const allActs = new Map<string, Pick<PassedArticleSegment, 'actTitle' | 'shortCode' | 'actId'>>();
        for (const seg of options.allArticles) {
          if (!allActs.has(seg.actId)) {
            allActs.set(seg.actId, { actId: seg.actId, actTitle: seg.actTitle, shortCode: seg.shortCode });
          }
        }
        let bestScore = 0;
        for (const act of allActs.values()) {
          const sc = actHint ? scoreActHintMatch(actHint, act) : 0;
          if (sc > bestScore) {
            bestScore = sc;
            restrictToAct = act.actId;
          }
        }
        if (bestScore < 4) restrictToAct = '';
      }
      const existsInBase = options.allArticles.some(
        (seg) =>
          (!restrictToAct || seg.actId === restrictToAct) &&
          !(hasExplicitActName && !restrictToAct) &&
          articleMatchesExact(seg.articleNumber, articleNum),
      );
      if (existsInBase) {
        status = 'not_in_prompt';
        statusNote =
          'Такая статья есть в базе, но её текст не передавался модели в этом запросе: ссылка сделана по памяти.';
      } else {
        status = 'missing';
        statusNote = 'Такой статьи нет в загруженной базе.';
      }
    } else {
      status = 'missing';
      statusNote = 'Такой статьи нет среди переданных модели норм.';
    }

    const dedupeKey = matchedSegment
      ? `found:${matchedSegment.actId}:${normalizeArtDigits(matchedSegment.articleNumber)}:${clausePrefix.toLowerCase()}`
      : `missing:${articleNum}:${actHint.toLowerCase()}`;

    const ref: VerifiedCitationRef = {
      id: dedupeKey,
      rawCitation: displayCitation,
      articleNumber: match[3],
      clauseHint: clausePrefix || undefined,
      actHint: actHint || undefined,
      found,
      matchedActId: matchedSegment?.actId,
      matchedActTitle: matchedSegment?.actTitle,
      matchedShortCode: matchedSegment?.shortCode,
      matchedArticleLabel: matchedSegment?.articleNumber,
      matchedHeading: matchedSegment?.heading,
      matchedContent: matchedSegment?.content,
      status,
      quote,
      statusNote,
    };

    const existing = results.get(dedupeKey);
    results.set(dedupeKey, existing ? mergeRefs(existing, ref) : ref);
  }

  // Fallback helper: also capture bare "статья" refs extracted by retriever if none found above (kept empty if nothing matched)
  void extractExplicitArticleNumbers;

  return Array.from(results.values());
}

/** Короткое описание проблем для промпта исправления. */
export function describeCitationProblems(refs: VerifiedCitationRef[]): string {
  return refs
    .filter(isProblemCitation)
    .map((r, i) => {
      const where = r.matchedShortCode ? ` (${r.matchedShortCode})` : '';
      const quote = r.quote ? ` Приведённая цитата: «${r.quote.slice(0, 300)}».` : '';
      return `${i + 1}. ${r.rawCitation}${where}: ${r.statusNote || 'ссылка не подтверждена'}${quote}`;
    })
    .join('\n');
}
