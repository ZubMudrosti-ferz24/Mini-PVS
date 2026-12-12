import {
  EDITION_STATUS_LABELS,
  HIERARCHY_LABELS,
  type ArticleSegment,
  type LawAct,
  type MatchedArticleRef,
} from '../types/legal';
import type { PassedArticleSegment } from './citationVerifier';
import { buildActCodes, buildNormId } from './normRef';

/** Бюджет «экономного» чтения (прежнее значение по умолчанию). */
export const DEFAULT_RETRIEVAL_CONTEXT_CHARS = 52_000;

export type ReadingMode = 'economy' | 'balanced' | 'max';

/** Сколько символов закона подаём в модель при разных режимах чтения. */
export const READING_MODE_CHARS: Record<ReadingMode, number> = {
  economy: DEFAULT_RETRIEVAL_CONTEXT_CHARS,
  balanced: 110_000,
  max: 260_000,
};

export const DEFAULT_READING_MODE: ReadingMode = 'balanced';

export function parseReadingMode(raw: string | undefined | null): ReadingMode {
  const v = String(raw || '').trim().toLowerCase();
  if (v === 'economy' || v === 'balanced' || v === 'max') return v;
  return DEFAULT_READING_MODE;
}

/** Подсказки «юридического планировщика»: какие нормы и термины, вероятно, нужны делу. */
export interface PlannerHints {
  articles: Array<{ act?: string; article: string }>;
  terms: string[];
}

export interface OmittedArticle {
  actTitle: string;
  shortCode: string;
  articleNumber: string;
  reason: 'budget' | 'partial';
}

export interface LegalContextResult {
  contextText: string;
  usedFullCorpus: boolean;
  /** full — подана вся активная база; selected — отбор статей. */
  mode: 'full' | 'selected';
  includedActTitles: string[];
  matchedRefs: MatchedArticleRef[];
  selectedArticles: PassedArticleSegment[];
  warnings: string[];
  totalCorpusChars: number;
  totalArticles: number;
  includedArticleCount: number;
  /** Важные статьи, которые не поместились целиком (или совсем). */
  omitted: OmittedArticle[];
  tableOfContentsIncluded: boolean;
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
// Время («14.30», «в 9:15»), суммы («2.5 млн», «1.500$»), телефоны и длинные числа — не номера статей и не слова для поиска.
const TIME_PATTERN_REGEX = /\b(?:[01]?\d|2[0-3]):[0-5]\d\b|(?<![а-яёa-z0-9])(?:(?:в|до|после|с|около)\s*)?(?:[01]?\d|2[0-3])\.[0-5]\d\s*час(?:а|ов)?(?![а-яёa-z0-9])|(?<![а-яёa-z0-9])(?:в|до|после|с|около)\s*(?:[01]?\d|2[0-3])\.[0-5]\d\b/gi;
const MONEY_PATTERN_REGEX =
  /\b\d+(?:[.,]\d+)?\s*(?:\$|₽|руб[а-я]*|долл[а-я]*|тыс[а-я.]*|млн|млрд|к\b|usd)/gi;
const LONG_NUMBER_REGEX = /\b\d{5,}\b/g;

/** Запрос для поиска без шума: даты, время, суммы, длинные числа заменяются пробелами. */
export function cleanQueryForSearch(text: string): string {
  return text
    .replace(DATE_PATTERN_REGEX, ' ')
    .replace(MONEY_PATTERN_REGEX, ' ')
    .replace(TIME_PATTERN_REGEX, ' ')
    .replace(LONG_NUMBER_REGEX, ' ')
    .replace(/[ \t]{2,}/g, ' ');
}

/** Номера статей, названные явно: «ст. 12.3», «статья 14», «статьи 5.1», «ст. 7а». Без «голых» чисел. */
export function extractStrictArticleNumbers(text: string): string[] {
  const withoutDates = text.replace(DATE_PATTERN_REGEX, ' ');
  const found = new Set<string>();
  const explicitRegex = /(?:ст\.?|стать[яиею]|статьях|статьям)\s*№?\s*(\d+(?:[.\-]\d+)*[а-яa-z]?)/gi;
  let match: RegExpExecArray | null;
  while ((match = explicitRegex.exec(withoutDates)) !== null) {
    if (match[1]) found.add(match[1].toLowerCase());
  }
  return Array.from(found);
}

/** «Голые» числа вида 12.3 / 2.1.4 без слова «статья»: возможны номера статей в кодексах SA, но это и время/суммы. */
export function extractSoftArticleNumbers(text: string): string[] {
  const cleaned = cleanQueryForSearch(text);
  const found = new Set<string>();
  const dottedRegex = /\b(\d+\.\d+(?:\.\d+)*[а-яa-z]?)\b/gi;
  let match: RegExpExecArray | null;
  while ((match = dottedRegex.exec(cleaned)) !== null) {
    if (match[1]) found.add(match[1].toLowerCase());
  }
  return Array.from(found);
}

export function extractExplicitArticleNumbers(text: string): string[] {
  const found = new Set<string>(extractStrictArticleNumbers(text));
  const withoutDates = text.replace(DATE_PATTERN_REGEX, ' ');
  // Also capture dotted code numbers like "12.3" or "2.1.4" (common in SA codes)
  const dottedRegex = /\b(\d+\.\d+(?:\.\d+)*[а-яa-z]?)\b/gi;
  let match: RegExpExecArray | null;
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

function articleNumberEquals(articleNumber: string, targetNum: string): boolean {
  const cleanedArt = articleNumber
    .toLowerCase()
    .replace(/^(?:ст\.?|статья|раздел|фрагмент)\s*/i, '')
    .trim();
  return cleanedArt !== '' && cleanedArt === targetNum.toLowerCase().trim();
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

const SPECIAL_HEADING_REGEX =
  /определени|понят|примечани|исключени|санкци|подсудност|срок|общие положени|полномочи|ответственност|порядок обжалован/i;

const PART_START_REGEX = /^(?:Часть\s+)?\d{1,3}(?:\.\d{1,3}){0,3}\.\s+\S/;

/** Обрезка длинной статьи по границе строки (лучше — по началу части), чтобы не рвать предложение посередине. */
function truncateArticleText(content: string, maxChars: number): string {
  if (content.length <= maxChars) return content;
  const lines = content.split('\n');
  const kept: string[] = [];
  let total = 0;
  for (const line of lines) {
    const add = line.length + 1;
    if (total + add > maxChars && kept.length > 0) break;
    kept.push(line);
    total += add;
  }
  // Откатываемся к началу последней части, если это не отбрасывает больше половины
  let cut = kept.length;
  for (let i = kept.length - 1; i > 0; i--) {
    if (PART_START_REGEX.test(kept[i].trim())) {
      if (kept.slice(0, i).join('\n').length >= maxChars * 0.5) cut = i;
      break;
    }
  }
  const shown = kept.slice(0, cut).join('\n').trimEnd();
  return `${shown}\n[ТЕКСТ СТАТЬИ ПОДАН НЕ ПОЛНОСТЬЮ: остальное не выдано. Ссылайся только на показанное.]`;
}

function buildNormBlock(params: {
  normId: string;
  act: LawAct;
  article: ArticleSegment;
  text: string;
  partial: boolean;
}): string {
  const { normId, act, article, text, partial } = params;
  const hierarchy = HIERARCHY_LABELS[act.hierarchyLevel] || `Ступень ${act.hierarchyLevel}`;
  const status = EDITION_STATUS_LABELS[act.editionStatus];
  const tags = [
    `НОРМА ${normId}`,
    act.title,
    hierarchy,
    `ред. ${act.editionDate}`,
    status,
    ...(act.effectiveFrom ? [`действует с ${act.effectiveFrom}`] : []),
    ...(act.effectiveTo ? [`действует по ${act.effectiveTo} включительно`] : []),
    ...(act.effectiveSource ? [`основание дат действия: ${act.effectiveSource}`] : []),
  ];
  if (article.chapter) tags.push(article.chapter);
  if (article.repealed) tags.push('УТРАТИЛА СИЛУ: не применять');
  if (partial) tags.push('ПОДАНА ЧАСТИЧНО');
  return `[${tags.join(' | ')}]\n${text}\n[КОНЕЦ НОРМЫ ${normId}]`;
}

function blockOverheadChars(normId: string, act: LawAct): number {
  return 140 + normId.length * 2 + act.title.length + act.editionDate.length + (act.effectiveFrom?.length || 0) + (act.effectiveTo?.length || 0) + (act.effectiveSource?.length || 0);
}

function buildTableOfContents(
  acts: LawAct[],
  actCodes: Map<string, string>,
  maxChars: number,
): string {
  const render = (headingMax: number | null): string => {
    const header =
      '=== ОГЛАВЛЕНИЕ БАЗЫ (какие статьи существуют; полный текст выдан только для отобранных статей ниже) ===';
    const lines: string[] = [header];
    for (const act of acts) {
      const code = actCodes.get(act.id) || act.shortCode;
      const items = act.articles
        .filter((a) => !a.isPreamble)
        .map((a) => {
          const num = a.articleNumber.replace(/^Ст\.\s*/i, 'ст.');
          const rep = a.repealed ? ' (утратила силу)' : '';
          if (headingMax === null) return `${num}${rep}`;
          const heading = a.heading.length > headingMax ? `${a.heading.slice(0, headingMax - 1)}…` : a.heading;
          return `${num} ${heading}${rep}`;
        });
      lines.push(`[${code}] ${items.join('; ') || 'статьи не распознаны'}`);
    }
    return lines.join('\n');
  };

  for (const headingMax of [70, 40, null] as Array<number | null>) {
    const text = render(headingMax);
    if (text.length <= maxChars) return text;
  }
  const compact = render(null);
  return `${compact.slice(0, Math.max(500, maxChars - 60))}\n[…оглавление сокращено по лимиту…]`;
}

export interface BuildLegalContextOptions {
  maxContextChars?: number;
  includeArchived?: boolean;
  /** ISO date of the legal event. When present, only editions with confirmed effective dates are eligible. */
  incidentDate?: string | null;
  plannerHints?: PlannerHints | null;
  /** false — всегда отбирать статьи (даже если вся база помещается). По умолчанию true. */
  allowFullCorpus?: boolean;
}

export function isValidIsoLegalDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function selectActsForIncidentDate(
  acts: LawAct[],
  incidentDate: string,
): { acts: LawAct[]; warnings: string[] } {
  if (!isValidIsoLegalDate(incidentDate)) {
    return {
      acts: [],
      warnings: ['Дата события указана в неверном формате; редакции НПА не отбирались.'],
    };
  }

  const groups = new Map<string, LawAct[]>();
  for (const act of acts) {
    const code = act.shortCode.trim().toLocaleLowerCase('ru-RU');
    const title = act.title.trim().toLocaleLowerCase('ru-RU');
    const key = title && title !== 'без названия'
      ? `title:${title}`
      : `code:${code || 'unknown'}`;
    const group = groups.get(key) || [];
    group.push(act);
    groups.set(key, group);
  }

  const selected: LawAct[] = [];
  const warnings: string[] = [];
  for (const editions of groups.values()) {
    const label = editions[0].shortCode || editions[0].title;
    const malformed = editions.filter((act) =>
      !isValidIsoLegalDate(act.effectiveFrom) ||
      typeof act.effectiveSource !== 'string' || act.effectiveSource.trim().length < 5 ||
      (Boolean(act.effectiveTo) && !isValidIsoLegalDate(act.effectiveTo)) ||
      (Boolean(act.effectiveFrom && act.effectiveTo) && String(act.effectiveTo) < String(act.effectiveFrom)),
    );
    if (malformed.length > 0) {
      warnings.push(
        `Для акта «${label}» не выбрана редакция на ${incidentDate}: у ${malformed.length} редакции(й) не указана или некорректна дата действия либо отсутствует источник, подтверждающий интервал.`,
      );
      continue;
    }

    const matches = editions.filter((act) =>
      String(act.effectiveFrom) <= incidentDate &&
      (!act.effectiveTo || act.effectiveTo >= incidentDate),
    );
    if (matches.length === 1) {
      selected.push(matches[0]);
    } else if (matches.length > 1) {
      warnings.push(
        `Для акта «${label}» на ${incidentDate} найдены пересекающиеся интервалы действия нескольких редакций; все они исключены до уточнения дат.`,
      );
    } else {
      warnings.push(
        `Для акта «${label}» не найдена редакция с подтверждённым интервалом действия на ${incidentDate}.`,
      );
    }
  }

  return { acts: selected.sort(compareActsDeterministic), warnings };
}

export function buildLegalContext(
  acts: LawAct[],
  queryText: string,
  options?: BuildLegalContextOptions,
): LegalContextResult {
  const maxContextChars = Math.max(
    4_000,
    options?.maxContextChars ?? DEFAULT_RETRIEVAL_CONTEXT_CHARS,
  );
  const includeArchived = options?.includeArchived ?? false;
  const allowFullCorpus = options?.allowFullCorpus ?? true;
  const plannerHints = options?.plannerHints ?? null;
  const incidentDate = options?.incidentDate?.trim() || undefined;

  // Deterministic order: hierarchyLevel ASC, then id ASC (for Gemini implicit caching stability)
  const allSortedActs = [...acts].sort(compareActsDeterministic);
  const warnings: string[] = [];

  if (allSortedActs.length === 0) {
    return {
      contextText:
        'НОРМАТИВНО-ПРАВОВАЯ БАЗА ПУСТА. Ни один акт штата San Andreas (Orlando) ещё не загружен.',
      usedFullCorpus: false,
      mode: 'selected',
      includedActTitles: [],
      matchedRefs: [],
      selectedArticles: [],
      warnings: ['В базе НПА отсутствуют загруженные нормативные акты.'],
      totalCorpusChars: 0,
      totalArticles: 0,
      includedArticleCount: 0,
      omitted: [],
      tableOfContentsIncluded: false,
    };
  }

  let sortedActs = allSortedActs;
  if (incidentDate) {
    const temporal = selectActsForIncidentDate(allSortedActs, incidentDate);
    sortedActs = temporal.acts;
    warnings.push(
      `Отбор редакций выполнен на дату события ${incidentDate}. Архивный статус сам по себе не исключает редакцию, если её интервал действия покрывает эту дату.`,
      'Система не проверяет подлинность и достоверность указанного источника дат автоматически. Источник необходимо проверить отдельно; также отдельно оцени обратную силу закона и переходные положения.',
      ...temporal.warnings,
    );
    if (sortedActs.length === 0) {
      return {
        contextText: [
          `=== ТЕМПОРАЛЬНЫЙ ОТБОР НПА НА ДАТУ ${incidentDate} ===`,
          'Не найдено ни одной редакции с подтверждённым интервалом действия на указанную дату. Не применяй неподтверждённые редакции и не подменяй их текущими.',
          ...warnings,
        ].join('\n'),
        usedFullCorpus: false,
        mode: 'selected',
        includedActTitles: [],
        matchedRefs: [],
        selectedArticles: [],
        warnings,
        totalCorpusChars: allSortedActs.reduce((sum, act) => sum + act.fullText.length, 0),
        totalArticles: 0,
        includedArticleCount: 0,
        omitted: [],
        tableOfContentsIncluded: false,
      };
    }
  }

  const unverifiedActs = sortedActs.filter((a) => a.editionStatus === 'unverified');
  if (unverifiedActs.length > 0) {
    warnings.push(
      `У следующих актов актуальность редакции не подтверждена: ${unverifiedActs.map((a) => a.title).join(', ')}.`,
    );
  }

  const archivedActs = sortedActs.filter((a) => a.editionStatus === 'archived');
  // Date-based selection has already chosen the historically applicable editions;
  // do not drop them merely because they are archived today.
  const candidateActs = incidentDate
    ? sortedActs
    : includeArchived
      ? sortedActs
      : sortedActs.filter((a) => a.editionStatus !== 'archived');

  if (candidateActs.length === 0 && archivedActs.length > 0) {
    warnings.push('В базе загружены только устаревшие (архивные) редакции актов.');
  }

  const activePool = incidentDate ? candidateActs : candidateActs.length > 0 ? candidateActs : sortedActs;
  const totalCorpusChars = activePool.reduce((sum, act) => sum + act.fullText.length, 0);
  const actCodes = buildActCodes(sortedActs);

  // Stable registry header in deterministic order (never includes query-dependent data)
  const registryLines = sortedActs.map((act) => {
    const hierarchy = HIERARCHY_LABELS[act.hierarchyLevel] || `Ступень ${act.hierarchyLevel}`;
    const status = EDITION_STATUS_LABELS[act.editionStatus];
    const code = actCodes.get(act.id) || act.shortCode;
    const effective = act.effectiveFrom
      ? ` | Действует: ${act.effectiveFrom} — ${act.effectiveTo || 'без установленной даты окончания'} | Источник дат: ${act.effectiveSource || 'не указан'}`
      : '';
    return `- ${act.title} [${code}] | Иерархия: ${hierarchy} | Редакция: ${act.editionDate} | Статус: ${status}${effective} | Статей: ${act.articleCount}`;
  });

  const registryBlock = `=== РЕЕСТР ЗАГРУЖЕННЫХ НПА ШТАТА SAN ANDREAS (ORLANDO) ===\n${registryLines.join('\n')}`;

  interface ArticleEntry {
    act: LawAct;
    articleIndex: number;
    article: ArticleSegment;
    headingStems: Map<string, number>;
    bodyStems: Map<string, number>;
    docLength: number;
    actMatchesQuery: boolean;
  }

  const queryLower = queryText.toLowerCase();
  const searchQuery = cleanQueryForSearch(queryText);
  const baseQueryStems = Array.from(new Set(tokenizeToStems(searchQuery)));
  const plannerStems = plannerHints
    ? Array.from(new Set(tokenizeToStems(plannerHints.terms.join(' '))))
    : [];
  const strictNumbers = extractStrictArticleNumbers(queryText);
  const softNumbers = extractSoftArticleNumbers(queryText);

  const entries: ArticleEntry[] = [];
  const docFreq = new Map<string, number>();
  let totalDocLength = 0;
  let totalArticles = 0;

  for (const act of activePool) {
    const actMatchesQuery =
      (act.shortCode.length >= 2 && queryLower.includes(act.shortCode.toLowerCase())) ||
      (act.title.length >= 3 && queryLower.includes(act.title.toLowerCase()));

    for (let i = 0; i < act.articles.length; i++) {
      const art = act.articles[i];
      totalArticles++;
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
        article: art,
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
      mode: 'selected',
      includedActTitles: [],
      matchedRefs: [],
      selectedArticles: [],
      warnings,
      totalCorpusChars,
      totalArticles: 0,
      includedArticleCount: 0,
      omitted: [],
      tableOfContentsIncluded: false,
    };
  }

  const totalDocs = entries.length;
  const avgDocLength = Math.max(1, totalDocLength / totalDocs);
  const k1 = 1.5;
  const b = 0.75;
  const keyOf = (actId: string, idx: number) => `${actId}::${idx}`;

  // Ограничиваем запрос самыми «редкими» словами: длинный рассказ о деле не должен утопить юридические термины
  const idfOf = (stem: string): number => {
    const df = docFreq.get(stem) || 0;
    if (df === 0) return 0;
    return Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5));
  };
  const queryStems = baseQueryStems
    .filter((s) => (docFreq.get(s) || 0) > 0)
    .sort((a, c) => idfOf(c) - idfOf(a))
    .slice(0, 80);

  // ---- Tier 4: явно названные пользователем статьи («ст. 12», «статья 14»)
  const explicitKeys = new Set<string>();
  // ---- Tier 3: статьи из плана планировщика
  const plannedKeys = new Set<string>();
  // ---- Tier 2: «голые» номера (12.3), перекрёстные ссылки
  const softKeys = new Set<string>();
  const crossRefKeys = new Set<string>();
  // ---- Tier 1: соседние и «служебные» статьи
  const neighborKeys = new Set<string>();

  const actNamedInQuery = (act: LawAct) =>
    (act.shortCode.length >= 2 && queryLower.includes(act.shortCode.toLowerCase())) ||
    (act.title.length >= 3 && queryLower.includes(act.title.toLowerCase()));
  const anyActNamedInQuery = activePool.some(actNamedInQuery);

  for (const num of strictNumbers) {
    const matching = entries.filter((e) => articleMatchesNumber(e.article.articleNumber, num));
    if (matching.length === 0) continue;
    const named = matching.filter((e) => e.actMatchesQuery);
    let chosen = matching;
    if (anyActNamedInQuery && named.length > 0) {
      chosen = named;
    } else {
      // Номер без акта: не тянем статью из всех актов сразу. Если подходящих актов много, понижаем до уровня «голых» номеров.
      const distinctActs = new Set(matching.map((e) => e.act.id));
      if (distinctActs.size > 3) {
        for (const e of matching) softKeys.add(keyOf(e.act.id, e.articleIndex));
        continue;
      }
    }
    for (const e of chosen) explicitKeys.add(keyOf(e.act.id, e.articleIndex));
  }

  for (const num of softNumbers) {
    const exact = entries.filter((e) => articleNumberEquals(e.article.articleNumber, num));
    if (exact.length === 0) continue;
    const named = exact.filter((e) => e.actMatchesQuery);
    const chosen = named.length > 0 ? named : exact.length <= 2 ? exact : [];
    for (const e of chosen) {
      const k = keyOf(e.act.id, e.articleIndex);
      if (!explicitKeys.has(k)) softKeys.add(k);
    }
  }

  if (plannerHints) {
    for (const planned of plannerHints.articles) {
      const actHint = (planned.act || '').toLowerCase().trim();
      for (const e of entries) {
        if (!articleMatchesNumber(e.article.articleNumber, planned.article)) continue;
        if (actHint) {
          const code = (actCodes.get(e.act.id) || e.act.shortCode).toLowerCase();
          const normalizeActHint = (value: string) =>
            value.toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/g, ' ').trim();
          const normalizedHint = normalizeActHint(actHint);
          const normalizedCode = normalizeActHint(code);
          const normalizedShortCode = normalizeActHint(e.act.shortCode);
          const normalizedTitle = normalizeActHint(e.act.title);
          // Planner output is untrusted: accept exact act code/title, or a sufficiently
          // distinctive title fragment. Never let a vague fragment match every act.
          const matchesAct =
            normalizedHint === normalizedCode ||
            normalizedHint === normalizedShortCode ||
            normalizedHint === normalizedTitle ||
            (normalizedHint.length >= 10 && normalizedTitle.includes(normalizedHint));
          if (!matchesAct) continue;
        }
        plannedKeys.add(keyOf(e.act.id, e.articleIndex));
      }
    }
  }

  // 1-hop перекрёстные ссылки («см. ст. N») из явных, плановых и «голых» статей внутри того же акта
  const anchorKeys = new Set<string>([...explicitKeys, ...plannedKeys, ...softKeys]);
  if (anchorKeys.size > 0) {
    for (const entry of entries) {
      if (!anchorKeys.has(keyOf(entry.act.id, entry.articleIndex))) continue;
      const refsInBody = extractStrictArticleNumbers(entry.article.content);
      if (refsInBody.length === 0) continue;
      for (const candidate of entries) {
        if (candidate.act.id !== entry.act.id) continue;
        const candKey = keyOf(candidate.act.id, candidate.articleIndex);
        if (anchorKeys.has(candKey)) continue;
        if (refsInBody.some((r) => articleMatchesNumber(candidate.article.articleNumber, r))) {
          crossRefKeys.add(candKey);
        }
      }
    }
  }

  interface ScoredSegment {
    entry: ArticleEntry;
    key: string;
    score: number;
    bm25: number;
    tierPriority: number; // 4 explicit, 3 planner, 2 soft/cross-ref, 1 neighbor/special, 0 ranked
  }

  const scoreEntry = (entry: ArticleEntry): number => {
    let bm25Score = 0;
    const addStem = (stem: string, weight: number) => {
      const idf = idfOf(stem);
      if (idf === 0) return;
      const hTf = entry.headingStems.get(stem) || 0;
      const bTf = entry.bodyStems.get(stem) || 0;
      const weightedTf = hTf * 2.5 + bTf;
      if (weightedTf > 0) {
        const tfNorm =
          (weightedTf * (k1 + 1)) /
          (weightedTf + k1 * (1 - b + b * (entry.docLength / avgDocLength)));
        bm25Score += idf * tfNorm * weight;
      }
    };
    for (const stem of queryStems) addStem(stem, 1);
    for (const stem of plannerStems) addStem(stem, 2);
    return bm25Score;
  };

  const scored: ScoredSegment[] = entries.map((entry) => {
    const key = keyOf(entry.act.id, entry.articleIndex);
    const art = entry.article;
    const bm25 = art.repealed ? 0 : scoreEntry(entry);
    const hierarchyBonus = (9 - entry.act.hierarchyLevel) * 1.25;
    const actBonus = entry.actMatchesQuery ? 3.5 : 0;
    const generalProvisionBonus =
      entry.articleIndex < 2 && entry.act.hierarchyLevel <= 3 ? 1.5 : 0;

    const tierPriority = explicitKeys.has(key)
      ? 4
      : plannedKeys.has(key)
      ? 3
      : softKeys.has(key) || crossRefKeys.has(key)
      ? 2
      : 0;
    const tierBonus = tierPriority === 4 ? 100 : tierPriority === 3 ? 80 : tierPriority === 2 ? 50 : 0;

    const totalScore = tierBonus + bm25 * 5 + hierarchyBonus + actBonus + generalProvisionBonus;
    return { entry, key, score: totalScore, bm25, tierPriority };
  });

  // Соседние и служебные статьи для самых релевантных: 1-й уровень
  const topRanked = [...scored]
    .filter((s) => s.tierPriority === 0 && s.bm25 > 0)
    .sort((a, c) => c.bm25 - a.bm25)
    .slice(0, 3);
  const anchors = [...scored.filter((s) => s.tierPriority >= 2), ...topRanked];
  const anchorActIds = new Set(anchors.map((s) => s.entry.act.id));
  for (const s of anchors) {
    for (const delta of [-1, 1]) {
      const neighbor = entries.find(
        (e) => e.act.id === s.entry.act.id && e.articleIndex === s.entry.articleIndex + delta,
      );
      if (neighbor && !neighbor.article.repealed) neighborKeys.add(keyOf(neighbor.act.id, neighbor.articleIndex));
    }
  }
  for (const actId of anchorActIds) {
    let specialAdded = 0;
    for (const e of entries) {
      if (e.act.id !== actId || e.article.repealed) continue;
      if (e.article.isPreamble ? e.article.charCount <= 6_000 : SPECIAL_HEADING_REGEX.test(e.article.heading)) {
        if (specialAdded >= 4 && !e.article.isPreamble) continue;
        neighborKeys.add(keyOf(e.act.id, e.articleIndex));
        if (!e.article.isPreamble) specialAdded++;
      }
    }
  }
  for (const s of scored) {
    if (s.tierPriority === 0 && neighborKeys.has(s.key)) {
      s.tierPriority = 1;
      s.score += 20;
    }
  }

  scored.sort((a, c) => {
    if (a.tierPriority !== c.tierPriority) return c.tierPriority - a.tierPriority;
    if (Math.abs(c.score - a.score) > 1e-6) return c.score - a.score;
    const actCmp = compareActsDeterministic(a.entry.act, c.entry.act);
    if (actCmp !== 0) return actCmp;
    return a.entry.articleIndex - c.entry.articleIndex;
  });

  const selectedByAct = new Map<string, Map<number, { text: string; partial: boolean }>>();
  const matchedRefs: MatchedArticleRef[] = [];
  const omitted: OmittedArticle[] = [];
  const pushRef = (s: ScoredSegment) => {
    matchedRefs.push({
      actTitle: s.entry.act.title,
      shortCode: s.entry.act.shortCode,
      articleNumber: s.entry.article.articleNumber,
      heading: s.entry.article.heading,
      score: Math.round(s.score * 10) / 10,
    });
  };

  // ---- Выбор: целиком вся база или отбор по приоритетам
  const fullCorpusChars = scored.reduce(
    (sum, s) => sum + s.entry.article.content.length + blockOverheadChars('x', s.entry.act),
    0,
  );
  const fullModeBudgetOk = registryBlock.length + fullCorpusChars <= maxContextChars;
  const useFullCorpus = allowFullCorpus && fullModeBudgetOk;

  let tocText = '';
  let usedChars = registryBlock.length;

  if (useFullCorpus) {
    for (const s of scored) {
      let map = selectedByAct.get(s.entry.act.id);
      if (!map) {
        map = new Map();
        selectedByAct.set(s.entry.act.id, map);
      }
      map.set(s.entry.articleIndex, { text: s.entry.article.content, partial: false });
    }
    // Для интерфейса показываем самые релевантные статьи
    const ranked = [...scored].sort((a, c) => c.score - a.score).slice(0, 15);
    for (const s of ranked) pushRef(s);
    usedChars += fullCorpusChars;
  } else {
    const tocBudget = Math.min(Math.floor(maxContextChars * 0.3), 40_000);
    tocText = buildTableOfContents(activePool, actCodes, tocBudget);
    usedChars += tocText.length + 1;

    // Лимит релевантных статей не должен преждевременно обрезать выборку: главный ограничитель — бюджет контекста.
    const MAX_RANKED_ARTICLES = 90;
    let rankedTaken = 0;

    for (const s of scored) {
      const { entry } = s;
      const art = entry.article;
      const normId = buildNormId(actCodes.get(entry.act.id) || entry.act.shortCode, art.articleNumber);

      // Служебный (уровень 0) отбор: только то, что хоть как-то релевантно запросу
      if (s.tierPriority === 0) {
        const eligible = s.bm25 > 0 || entry.actMatchesQuery || (entry.articleIndex < 2 && entry.act.hierarchyLevel <= 3);
        if (!eligible || art.repealed) continue;
        if (rankedTaken >= MAX_RANKED_ARTICLES) continue;
      }
      if (art.repealed && s.tierPriority < 4) continue;

      const overhead = blockOverheadChars(normId, entry.act);
      const remaining = maxContextChars - usedChars;
      let text = art.content;
      let partial = false;

      if (art.content.length + overhead > remaining) {
        if (s.tierPriority >= 2 && remaining - overhead >= 800) {
          text = truncateArticleText(art.content, remaining - overhead - 120);
          partial = true;
          omitted.push({
            actTitle: entry.act.title,
            shortCode: entry.act.shortCode,
            articleNumber: art.articleNumber,
            reason: 'partial',
          });
        } else {
          if (s.tierPriority >= 1) {
            omitted.push({
              actTitle: entry.act.title,
              shortCode: entry.act.shortCode,
              articleNumber: art.articleNumber,
              reason: 'budget',
            });
          }
          if (remaining < 500) break;
          continue;
        }
      }

      let map = selectedByAct.get(entry.act.id);
      if (!map) {
        map = new Map();
        selectedByAct.set(entry.act.id, map);
      }
      if (map.has(entry.articleIndex)) continue;
      map.set(entry.articleIndex, { text, partial });
      usedChars += text.length + overhead;
      if (s.tierPriority === 0) rankedTaken++;
      if (matchedRefs.length < 15) pushRef(s);
    }

    if (omitted.length > 0) {
      const notFit = omitted.filter((o) => o.reason === 'budget');
      const partial = omitted.filter((o) => o.reason === 'partial');
      if (notFit.length > 0) {
        warnings.push(
          `Не поместились в лимит контекста и не переданы модели: ${notFit
            .slice(0, 8)
            .map((o) => `${o.articleNumber} (${o.shortCode})`)
            .join(', ')}${notFit.length > 8 ? ' и др.' : ''}.`,
        );
      }
      if (partial.length > 0) {
        warnings.push(
          `Поданы не полностью (длинные статьи): ${partial
            .slice(0, 8)
            .map((o) => `${o.articleNumber} (${o.shortCode})`)
            .join(', ')}.`,
        );
      }
    }
  }

  // Output excerpts strictly in deterministic act order (hierarchy ASC, id ASC) and article index ASC
  const excerpts: string[] = [];
  const includedActTitles: string[] = [];
  const selectedArticles: PassedArticleSegment[] = [];

  for (const act of activePool) {
    const picked = selectedByAct.get(act.id);
    if (!picked || picked.size === 0) continue;
    includedActTitles.push(act.title);
    const ordered = Array.from(picked.keys()).sort((a, c) => a - c);
    const status = EDITION_STATUS_LABELS[act.editionStatus];
    const hierarchy = HIERARCHY_LABELS[act.hierarchyLevel] || `Ступень ${act.hierarchyLevel}`;
    const actCode = actCodes.get(act.id) || act.shortCode;
    const body = ordered
      .map((idx) => {
        const art = act.articles[idx];
        const info = picked.get(idx)!;
        const normId = buildNormId(actCode, art.articleNumber);
        selectedArticles.push({
          actId: act.id,
          actTitle: act.title,
          shortCode: act.shortCode,
          hierarchyLevel: act.hierarchyLevel,
          articleNumber: art.articleNumber,
          heading: art.heading,
          content: info.text,
          normId,
          partial: info.partial || undefined,
          repealed: art.repealed || undefined,
          parts: art.parts,
        });
        return buildNormBlock({ normId, act, article: art, text: info.text, partial: info.partial });
      })
      .join('\n\n');
    excerpts.push(
      `\n=== ВЫДЕРЖКИ ИЗ АКТА: ${act.title} (${act.shortCode}) ===\nЮридическая сила: ${hierarchy} | Редакция: ${act.editionDate} | Статус: ${status}\n${body}`,
    );
  }

  const contextText = `${registryBlock}\n${tocText ? `\n${tocText}\n` : ''}${excerpts.join('\n')}`;

  return {
    contextText,
    usedFullCorpus: useFullCorpus,
    mode: useFullCorpus ? 'full' : 'selected',
    includedActTitles,
    matchedRefs: matchedRefs.slice(0, 15),
    selectedArticles,
    warnings,
    totalCorpusChars,
    totalArticles,
    includedArticleCount: selectedArticles.length,
    omitted,
    tableOfContentsIncluded: Boolean(tocText),
  };
}
