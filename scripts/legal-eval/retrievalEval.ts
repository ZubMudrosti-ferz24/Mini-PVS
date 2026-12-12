import type { LawAct } from '../../src/types/legal';
import { buildLegalContext, type PlannerHints } from '../../src/utils/legalRetriever';
import type { EvalCase, RetrievalReport } from './types';

function norm(label: string): string {
  return label.replace(/^\s*(?:ст\.?|п\.?)\s*/i, '').trim().toLowerCase();
}

/**
 * Проверка подбора норм БЕЗ вызова нейросети: попали ли нужные статьи в контекст модели,
 * и поданы ли они целиком. Не требует ключей и сети.
 */
export function evaluateRetrieval(
  c: EvalCase,
  acts: LawAct[],
  options: { maxContextChars: number; allowFullCorpus?: boolean; plannerHints?: PlannerHints | null },
): RetrievalReport {
  const ctx = buildLegalContext(acts, `${c.query}\n${c.extraNotes || ''}`, {
    maxContextChars: options.maxContextChars,
    allowFullCorpus: options.allowFullCorpus,
    plannerHints: options.plannerHints ?? null,
  });
  const missing: string[] = [];
  const partial: string[] = [];
  let found = 0;
  for (const n of c.expectations.requiredNorms) {
    const hit = ctx.selectedArticles.find(
      (a) => a.shortCode.toLowerCase() === n.act.toLowerCase() && norm(a.articleNumber) === n.article.toLowerCase(),
    );
    const label = `${n.act}:ст.${n.article}`;
    if (!hit) missing.push(label);
    else {
      found++;
      if (hit.partial) partial.push(label);
    }
  }
  return {
    mode: ctx.mode,
    maxContextChars: options.maxContextChars,
    requiredFound: found,
    requiredTotal: c.expectations.requiredNorms.length,
    missing,
    partial,
    contextChars: ctx.contextText.length,
  };
}
