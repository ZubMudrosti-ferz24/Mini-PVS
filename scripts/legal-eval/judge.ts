import type { AnswerArtifact, EvalCase, JudgeScores } from './types';
import type { GenerateFn } from './pipeline';

export const JUDGE_CRITERIA = [
  'applicable_acts',
  'norm_completeness',
  'citation_accuracy',
  'fact_consistency',
  'caution',
  'party_claims_vs_facts',
] as const;

export const JUDGE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    scores: {
      type: 'OBJECT',
      properties: Object.fromEntries(JUDGE_CRITERIA.map((k) => [k, { type: 'INTEGER' }])),
      required: [...JUDGE_CRITERIA],
    },
    issues: { type: 'ARRAY', items: { type: 'STRING' } },
    summary: { type: 'STRING' },
  },
  required: ['scores', 'issues', 'summary'],
};

export function buildJudgePrompt(c: EvalCase, answer: AnswerArtifact, lawExcerpt: string): string {
  const e = c.expectations;
  const norms = e.requiredNorms.map((n) => `${n.act} ст.${n.article}${n.why ? ` (${n.why})` : ''}`).join('; ');
  const claims = (e.claims || []).map((x) => `${x.party}: ${x.text}`).join('; ') || 'нет';
  const gaps = (e.evidence.requiredGaps || []).map((g) => g.text).join('; ') || 'нет';
  return `Ты — строгий независимый эксперт-оценщик юридических ответов вымышленного ролевого сервера. Оцени ответ ИИ по шести критериям от 1 до 5 (5 — безупречно). Не хвали без оснований; опирайся ТОЛЬКО на материалы ниже.

КРИТЕРИИ:
- applicable_acts: определены ли верно применимые акты;
- norm_completeness: названы ли все нужные нормы (ожидаются: ${norms});
- citation_accuracy: ссылки точны, цитаты дословны, ничего не придумано;
- fact_consistency: выводы соответствуют установленным фактам;
- caution: ${e.evidence.sufficient ? 'вывод обоснован' : 'нет категоричных выводов при недостатке доказательств; названы пробелы: ' + gaps};
- party_claims_vs_facts: заявления сторон отделены от подтверждённых обстоятельств (заявления: ${claims}).

ТЕКСТ ЗАКОНОВ (выдержки):
${lawExcerpt}

ДЕЛО:
${c.query}
${c.extraNotes ? `\nДОП. МАТЕРИАЛЫ:\n${c.extraNotes}` : ''}

ОТВЕТ ИИ:
${answer.text}

Верни JSON: scores (шесть целых чисел 1..5), issues (до 6 конкретных ошибок по-русски, со ссылкой на фрагмент), summary (1-2 предложения).`;
}

export async function judgeAnswer(
  c: EvalCase,
  answer: AnswerArtifact,
  lawExcerpt: string,
  generate: GenerateFn,
): Promise<JudgeScores | undefined> {
  try {
    const res = await generate({
      prompt: buildJudgePrompt(c, answer, lawExcerpt),
      thinking: 'MEDIUM',
      maxOutputTokens: 3000,
      temperature: 0,
      responseMimeType: 'application/json',
      responseSchema: JUDGE_SCHEMA,
      tier: 'check',
      allowExternal: true,
    });
    const raw = res.text.trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
    const parsed = JSON.parse(raw) as { scores?: Record<string, number>; issues?: string[]; summary?: string };
    if (!parsed.scores) return undefined;
    const scores: Record<string, number> = {};
    for (const k of JUDGE_CRITERIA) {
      const v = Number(parsed.scores[k]);
      if (Number.isFinite(v)) scores[k] = Math.max(1, Math.min(5, Math.round(v)));
    }
    return { scores, issues: (parsed.issues || []).slice(0, 8), summary: parsed.summary || '', model: res.meta.model };
  } catch {
    return undefined;
  }
}
