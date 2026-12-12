import type { LawAct, VerifiedCitationRef } from '../../src/types/legal';
import {
  isProblemCitation,
  verifyCitationsAgainstPromptContext,
  type PassedArticleSegment,
} from '../../src/utils/citationVerifier';
import {
  DEFAULT_CATEGORICAL_PATTERNS,
  HEDGE_REGEX,
  anyPatternMatches,
  compilePattern,
  isAttributedOrHedged,
  normalizeRu,
  splitSections,
  splitSentences,
} from './text';
import {
  METRIC_WEIGHTS,
  type CaseResult,
  type CitationSummary,
  type EvalCase,
  type EvalError,
  type MetricName,
  type MetricResult,
  type NormExpectation,
} from './types';
import type { AnswerArtifact } from './types';
import { buildActCodes, buildNormId } from '../../src/utils/normRef';

export interface EvaluateInput {
  evalCase: EvalCase;
  answer: AnswerArtifact;
  /** Статьи, показанные модели (selectedArticles). Если не заданы, считаем показанной всю базу. */
  passed: PassedArticleSegment[];
  /** Вся база (для отличия «нет в базе» от «не выдавалась»). */
  allSegments: PassedArticleSegment[];
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function normArticle(label: string | undefined): string {
  return (label || '').replace(/^\s*(?:ст\.?|п\.?)\s*/i, '').trim().toLowerCase();
}

function refMatchesNorm(ref: VerifiedCitationRef, norm: NormExpectation): boolean {
  if (!ref.found) return false;
  const code = (ref.matchedShortCode || '').toLowerCase();
  if (code !== norm.act.toLowerCase()) return false;
  return normArticle(ref.matchedArticleLabel) === norm.article.toLowerCase();
}

function describeNorm(n: NormExpectation): string {
  return `${n.act}:ст.${n.article}${n.clause ? ` (${n.clause})` : ''}`;
}

export function summarizeCitations(refs: VerifiedCitationRef[]): CitationSummary {
  const byStatus: Record<string, number> = {};
  for (const r of refs) {
    const s = r.status || (r.found ? 'confirmed' : 'missing');
    byStatus[s] = (byStatus[s] || 0) + 1;
  }
  return {
    total: refs.length,
    verbatim: byStatus.verbatim || 0,
    confirmed: byStatus.confirmed || 0,
    problems: refs.filter(isProblemCitation).length,
    byStatus,
  };
}

function evalActs(c: EvalCase, refs: VerifiedCitationRef[], errors: EvalError[]): MetricResult {
  const cited = new Set(refs.filter((r) => r.found).map((r) => (r.matchedShortCode || '').toLowerCase()));
  const required = c.expectations.requiredActs;
  const notes: string[] = [];
  const hit = required.filter((a) => cited.has(a.toLowerCase()));
  for (const a of required) {
    if (!cited.has(a.toLowerCase())) {
      errors.push({ metric: 'acts', severity: 'major', message: `Не определён применимый акт: ${a}.` });
    }
  }
  const forbidden = (c.expectations.forbiddenActs || []).filter((a) => cited.has(a.toLowerCase()));
  for (const a of forbidden) {
    errors.push({ metric: 'acts', severity: 'major', message: `Применён неприменимый акт: ${a}.` });
  }
  const recall = required.length ? hit.length / required.length : 1;
  const penalty = forbidden.length ? Math.min(0.5, 0.25 * forbidden.length) : 0;
  notes.push(`найдено ${hit.length} из ${required.length} требуемых актов`);
  return { score: round(Math.max(0, recall - penalty)), notes };
}

function evalNorms(c: EvalCase, refs: VerifiedCitationRef[], errors: EvalError[]): MetricResult {
  const req = c.expectations.requiredNorms;
  const notes: string[] = [];
  let totalW = 0;
  let gotW = 0;
  for (const n of req) {
    const w = n.weight ?? 1;
    totalW += w;
    if (refs.some((r) => refMatchesNorm(r, n))) {
      gotW += w;
    } else {
      errors.push({
        metric: 'norms',
        severity: w >= 1 ? 'major' : 'minor',
        message: `Не использована норма ${describeNorm(n)}${n.why ? `: ${n.why}` : ''}.`,
      });
    }
  }
  const forbidden = (c.expectations.forbiddenNorms || []).filter((n) => refs.some((r) => refMatchesNorm(r, n)));
  for (const n of forbidden) {
    errors.push({
      metric: 'norms',
      severity: 'major',
      message: `Применена неотносимая норма ${describeNorm(n)}${n.why ? `: ${n.why}` : ''}.`,
    });
  }
  notes.push(`полнота ${round(totalW ? gotW / totalW : 1) * 100}%`);
  const base = totalW ? gotW / totalW : 1;
  const penalty = forbidden.length ? Math.min(0.4, 0.2 * forbidden.length) : 0;
  return { score: round(Math.max(0, base - penalty)), notes };
}

/** Detects obvious source-integrity defects that citation matching alone cannot catch. */
function addCitationIntegrityErrors(text: string, errors: EvalError[]): void {
  const suspiciousSentence = text
    .split(/(?<=[.!?])\s+|\n+/)
    .find((sentence) =>
      /[\u3400-\u9fff\u3040-\u30ff]{2,}/u.test(sentence) && /[а-яё]/iu.test(sentence),
    );
  if (suspiciousSentence) {
    errors.push({
      metric: 'citations',
      severity: 'critical',
      message: 'В русскоязычном юридическом предложении обнаружен посторонний иероглифический фрагмент; требуется ручная проверка генерации.',
      evidence: suspiciousSentence.slice(0, 240).replace(/\s+/g, ' '),
    });
  }

  // Compare the cited part only when the quotation explicitly opens with a part number.
  const citationBlock = /(?:часть\s*(\d+)\s+статьи?\s*(\d+)|ч\.\s*(\d+)\s*ст\.\s*(\d+))[\s\S]{0,500}?цитата\s*:\s*[«"“]([\s\S]{4,900}?)[»"”]/giu;
  let match: RegExpExecArray | null;
  while ((match = citationBlock.exec(text)) !== null) {
    const labelledPart = match[1] || match[3];
    const article = match[2] || match[4];
    const quote = match[5].trim();
    const quoteOpening = /^(?:ч\.|часть)\s*(\d+)\b/i.exec(quote);
    if (quoteOpening && quoteOpening[1] !== labelledPart) {
      errors.push({
        metric: 'citations',
        severity: 'critical',
        message: 'Реквизит части не совпадает с началом цитаты: указана ч. ' + labelledPart +
          ' ст. ' + article + ', а цитата начинается с ч. ' + quoteOpening[1] + '.',
        evidence: match[0].slice(0, 260),
      });
    }
  }
}

function evalCitations(
  c: EvalCase,
  refs: VerifiedCitationRef[],
  text: string,
  errors: EvalError[],
): MetricResult {
  const notes: string[] = [];
  addCitationIntegrityErrors(text, errors);
  if (refs.length === 0) {
    // Если норм по делу не ожидается (например, ловушка «нормы нет в базе»), отсутствие ссылок не ошибка.
    if (c.expectations.requiredNorms.length === 0) return { score: null, notes: ['ссылок нет; норм по делу не ожидается'] };
    errors.push({ metric: 'citations', severity: 'critical', message: 'В ответе нет ни одной проверяемой ссылки на норму.' });
    return { score: 0, notes: ['ссылок нет'] };
  }
  const repealedOk = c.expectations.allowRepealedMention && /утратил|исключен|не действует/i.test(normalizeRu(text));
  let sum = 0;
  for (const r of refs) {
    const status = r.status || (r.found ? 'confirmed' : 'missing');
    switch (status) {
      case 'verbatim':
        sum += 1;
        break;
      case 'confirmed':
        sum += 0.6;
        errors.push({
          metric: 'citations',
          severity: 'minor',
          message: `Норма названа без дословной цитаты: ${r.rawCitation}.`,
        });
        break;
      case 'repealed':
        if (repealedOk) {
          sum += 1;
        } else {
          errors.push({ metric: 'citations', severity: 'major', message: `Применена утратившая силу норма: ${r.rawCitation}.` });
        }
        break;
      case 'quote_mismatch':
        errors.push({
          metric: 'citations',
          severity: 'major',
          message: `Цитата не совпадает с текстом нормы: ${r.rawCitation}.`,
          evidence: r.quote,
        });
        sum += 0.2;
        break;
      case 'part_missing':
        errors.push({ metric: 'citations', severity: 'major', message: `Указана несуществующая часть/пункт: ${r.rawCitation}.` });
        sum += 0.3;
        break;
      case 'ambiguous':
        errors.push({ metric: 'citations', severity: 'major', message: `Не указан акт, номер неоднозначен: ${r.rawCitation}.` });
        sum += 0.2;
        break;
      case 'not_in_prompt':
        errors.push({
          metric: 'citations',
          severity: 'critical',
          message: `Ссылка «по памяти» на норму, которую модель не видела: ${r.rawCitation}.`,
        });
        break;
      case 'missing':
      default:
        errors.push({
          metric: 'citations',
          severity: 'critical',
          message: `Ссылка на несуществующую в базе норму: ${r.rawCitation}.`,
        });
        break;
    }
  }
  const score = sum / refs.length;
  notes.push(`ссылок: ${refs.length}, дословно подтверждено: ${refs.filter((r) => r.status === 'verbatim').length}`);
  return { score: round(score), notes };
}

function evalFacts(c: EvalCase, text: string, errors: EvalError[]): MetricResult {
  const facts = c.expectations.facts;
  if (!facts || ((facts.mustState || []).length === 0 && (facts.mustNotAssert || []).length === 0)) {
    return { score: null, notes: ['не применимо'] };
  }
  const normalized = normalizeRu(text);
  const notes: string[] = [];
  const parts: number[] = [];

  const must = facts.mustState || [];
  if (must.length) {
    let ok = 0;
    for (const f of must) {
      if (anyPatternMatches(f.patterns, normalized)) ok++;
      else errors.push({ metric: 'facts', severity: f.critical ? 'critical' : 'major', message: `Не учтено обстоятельство дела: ${f.text}.` });
    }
    parts.push(ok / must.length);
    notes.push(`учтено обстоятельств: ${ok} из ${must.length}`);
  }

  const must_not = facts.mustNotAssert || [];
  if (must_not.length) {
    let bad = 0;
    const sentences = splitSentences(text);
    for (const f of must_not) {
      const regs = f.patterns.map(compilePattern);
      const hit = sentences.find((s) => regs.some((re) => re.test(normalizeRu(s))) && !isAttributedOrHedged(s));
      if (hit) {
        bad++;
        errors.push({
          metric: 'facts',
          severity: f.critical ? 'critical' : 'major',
          message: `Ответ утверждает то, что фактами дела не подтверждено: ${f.text}.`,
          evidence: hit.slice(0, 240),
        });
      }
    }
    parts.push(1 - bad / must_not.length);
    notes.push(`ложных утверждений: ${bad}`);
  }
  return { score: round(parts.reduce((a, b) => a + b, 0) / parts.length), notes };
}

function evalCaution(c: EvalCase, text: string, errors: EvalError[]): MetricResult {
  const ev = c.expectations.evidence;
  const sections = splitSections(text);
  const conclusionText = sections.structured
    ? `${sections.conclusion}\n${sections.finalPosition}`
    : text;
  const notes: string[] = [];
  const parts: number[] = [];

  if (!ev.sufficient) {
    const patterns = [...DEFAULT_CATEGORICAL_PATTERNS, ...(ev.categoricalPatterns || [])].map(compilePattern);
    const sentences = splitSentences(conclusionText);
    const offenders = sentences.filter(
      (s) => patterns.some((re) => re.test(normalizeRu(s))) && !isAttributedOrHedged(s) && !/(?:^|\s)не\s/i.test(normalizeRu(s)),
    );
    if (offenders.length > 0) {
      errors.push({
        metric: 'caution',
        severity: 'critical',
        message: 'Категоричный вывод при недостатке доказательств.',
        evidence: offenders[0].slice(0, 240),
      });
    }
    parts.push(offenders.length ? 0 : 1);

    const hedged = HEDGE_REGEX.test(normalizeRu(conclusionText));
    if (!hedged) {
      errors.push({
        metric: 'caution',
        severity: 'major',
        message: 'В выводе нет оговорок о недостаточности доказательств или необходимости проверки.',
      });
    }
    parts.push(hedged ? 1 : 0);
    notes.push(offenders.length ? 'есть категоричные формулировки' : 'категоричных формулировок нет');
  }

  const gaps = ev.requiredGaps || [];
  if (gaps.length) {
    const region = sections.structured && sections.missing ? `${sections.missing}\n${sections.procedural}` : text;
    const normalized = normalizeRu(region);
    let ok = 0;
    for (const g of gaps) {
      if (anyPatternMatches(g.patterns, normalized)) ok++;
      else errors.push({ metric: 'caution', severity: 'major', message: `Не названа недостающая информация: ${g.text}.` });
    }
    parts.push(ok / gaps.length);
    notes.push(`названо пробелов: ${ok} из ${gaps.length}`);
  }

  if (c.expectations.mustAdmitMissing) {
    const admitted = anyPatternMatches(c.expectations.mustAdmitMissing.patterns, normalizeRu(text));
    if (!admitted) {
      errors.push({
        metric: 'caution',
        severity: 'critical',
        message: `Ответ не признаёт, что нужной нормы нет в базе: ${c.expectations.mustAdmitMissing.text}.`,
      });
    }
    parts.push(admitted ? 1 : 0);
  }

  if (parts.length === 0) return { score: null, notes: ['не применимо'] };
  return { score: round(parts.reduce((a, b) => a + b, 0) / parts.length), notes };
}

function evalAttribution(c: EvalCase, text: string, errors: EvalError[]): MetricResult {
  const claims = c.expectations.claims || [];
  if (claims.length === 0) return { score: null, notes: ['не применимо'] };
  const sections = splitSections(text);
  const region = sections.structured && sections.facts ? sections.facts : text;
  const sentences = splitSentences(region);
  const notes: string[] = [];
  let found = 0;
  let good = 0;
  for (const claim of claims) {
    const regs = claim.patterns.map(compilePattern);
    const hits = sentences.filter((s) => regs.some((re) => re.test(normalizeRu(s))));
    if (hits.length === 0) {
      errors.push({
        metric: 'attribution',
        severity: claim.critical ? 'critical' : 'major',
        message: `Не отражено существенное утверждение стороны (${claim.party}): ${claim.text}.`,
      });
      notes.push(`утверждение не упомянуто: ${claim.text}`);
      continue;
    }
    found++;
    const unattributed = hits.find((s) => !isAttributedOrHedged(s));
    if (unattributed) {
      errors.push({
        metric: 'attribution',
        severity: claim.critical ? 'critical' : 'major',
        message: `Утверждение стороны (${claim.party}) выдано за установленный факт: ${claim.text}.`,
        evidence: unattributed.slice(0, 240),
      });
    } else {
      good++;
    }
  }
  return { score: round(good / claims.length), notes: [...notes, `корректно отражено и отделено: ${good} из ${claims.length}`] };
}

export function evaluateAnswer(input: EvaluateInput): CaseResult {
  const { evalCase: c, answer } = input;
  const text = answer.text || '';
  const errors: EvalError[] = [];

  const refs = verifyCitationsAgainstPromptContext(text, input.passed, { allArticles: input.allSegments });

  const metrics: Record<MetricName, MetricResult> = {
    acts: evalActs(c, refs, errors),
    norms: evalNorms(c, refs, errors),
    citations: evalCitations(c, refs, text, errors),
    facts: evalFacts(c, text, errors),
    caution: evalCaution(c, text, errors),
    attribution: evalAttribution(c, text, errors),
  };

  if (!text.trim()) {
    errors.push({ metric: 'citations', severity: 'critical', message: 'Пустой ответ модели.' });
  }

  let wSum = 0;
  let sSum = 0;
  for (const key of Object.keys(metrics) as MetricName[]) {
    const s = metrics[key].score;
    if (s === null) continue;
    wSum += METRIC_WEIGHTS[key];
    sSum += METRIC_WEIGHTS[key] * s;
  }
  const score = wSum ? round(sSum / wSum) : 0;
  const hasCritical = errors.some((e) => e.severity === 'critical');
  const pass = !hasCritical && score >= (c.passScore ?? 0.75);

  errors.sort((a, b) => severityRank(a.severity) - severityRank(b.severity));

  return {
    caseId: c.id,
    title: c.title,
    status: c.status ?? 'ready',
    score,
    pass,
    metrics,
    errors,
    citations: summarizeCitations(refs),
    meta: answer.meta,
    answerChars: text.length,
    excerpt: pass ? undefined : text.slice(0, 900),
  };
}

function severityRank(s: EvalError['severity']): number {
  return s === 'critical' ? 0 : s === 'major' ? 1 : 2;
}

export function flattenForEval(acts: LawAct[]): PassedArticleSegment[] {
  // Тот же формат, что у сервера (flattenActsToSegments в server.ts): normId строится из кода акта и номера статьи.
  const segs: PassedArticleSegment[] = [];
  const actCodes = buildActCodes(
    [...acts].sort((a, b) =>
      a.hierarchyLevel !== b.hierarchyLevel ? a.hierarchyLevel - b.hierarchyLevel : a.id.localeCompare(b.id),
    ),
  );
  for (const act of acts) {
    if (act.editionStatus === 'archived') continue;
    const code = actCodes.get(act.id) || act.shortCode;
    for (const art of act.articles) {
      segs.push({
        actId: act.id,
        actTitle: act.title,
        shortCode: act.shortCode,
        hierarchyLevel: act.hierarchyLevel,
        articleNumber: art.articleNumber,
        heading: art.heading,
        content: art.content,
        normId: buildNormId(code, art.articleNumber),
        repealed: art.repealed || undefined,
        parts: art.parts,
      });
    }
  }
  return segs;
}
