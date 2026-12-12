import { METRIC_LABELS, type MetricName, type RunResult } from './types';

export interface CaseDelta {
  caseId: string;
  title: string;
  scoreA: number | null;
  scoreB: number | null;
  delta: number | null;
  passA: boolean | null;
  passB: boolean | null;
  criticalA: number;
  criticalB: number;
  verdict: 'улучшение' | 'регресс' | 'без изменений' | 'новое дело' | 'нет в новой версии';
  metricDeltas: Partial<Record<MetricName, number>>;
}

export interface Comparison {
  a: RunResult['run'];
  b: RunResult['run'];
  avgA: number;
  avgB: number;
  avgDelta: number;
  cases: CaseDelta[];
  regressions: CaseDelta[];
  improvements: CaseDelta[];
  metricDeltas: Partial<Record<MetricName, number>>;
}

const EPS = 0.03;

export function compareRuns(a: RunResult, b: RunResult): Comparison {
  const ids = Array.from(new Set([...a.cases.map((c) => c.caseId), ...b.cases.map((c) => c.caseId)]));
  const rows: CaseDelta[] = ids.map((id) => {
    const ca = a.cases.find((c) => c.caseId === id);
    const cb = b.cases.find((c) => c.caseId === id);
    const critical = (r?: typeof ca) => (r ? r.errors.filter((e) => e.severity === 'critical').length : 0);
    const metricDeltas: Partial<Record<MetricName, number>> = {};
    if (ca && cb) {
      for (const m of Object.keys(METRIC_LABELS) as MetricName[]) {
        const x = ca.metrics[m].score;
        const y = cb.metrics[m].score;
        if (x !== null && y !== null) metricDeltas[m] = Math.round((y - x) * 1000) / 1000;
      }
    }
    const delta = ca && cb ? Math.round((cb.score - ca.score) * 1000) / 1000 : null;
    let verdict: CaseDelta['verdict'] = 'без изменений';
    if (!ca) verdict = 'новое дело';
    else if (!cb) verdict = 'нет в новой версии';
    else if (critical(cb) > critical(ca) || (delta !== null && delta < -EPS) || (ca.pass && !cb.pass)) verdict = 'регресс';
    else if (critical(cb) < critical(ca) || (delta !== null && delta > EPS) || (!ca.pass && cb.pass)) verdict = 'улучшение';
    return {
      caseId: id,
      title: (cb || ca)!.title,
      scoreA: ca ? ca.score : null,
      scoreB: cb ? cb.score : null,
      delta,
      passA: ca ? ca.pass : null,
      passB: cb ? cb.pass : null,
      criticalA: critical(ca),
      criticalB: critical(cb),
      verdict,
      metricDeltas,
    };
  });
  const metricDeltas: Partial<Record<MetricName, number>> = {};
  for (const m of Object.keys(METRIC_LABELS) as MetricName[]) {
    const x = a.summary.byMetric[m];
    const y = b.summary.byMetric[m];
    if (x !== null && y !== null) metricDeltas[m] = Math.round((y - x) * 1000) / 1000;
  }
  return {
    a: a.run,
    b: b.run,
    avgA: a.summary.avgScore,
    avgB: b.summary.avgScore,
    avgDelta: Math.round((b.summary.avgScore - a.summary.avgScore) * 1000) / 1000,
    cases: rows,
    regressions: rows.filter((r) => r.verdict === 'регресс'),
    improvements: rows.filter((r) => r.verdict === 'улучшение'),
    metricDeltas,
  };
}

const pct = (v: number | null) => (v === null ? '—' : `${Math.round(v * 100)}%`);
const signed = (v: number | null | undefined) =>
  v === null || v === undefined ? '—' : `${v > 0 ? '+' : ''}${Math.round(v * 100)} п.п.`;

export function renderComparisonMarkdown(cmp: Comparison): string {
  const lines: string[] = [];
  lines.push('# Сравнение запусков оценки юридического ядра', '');
  lines.push(`| | A (база) | B (новая) |`, `|---|---|---|`);
  lines.push(`| Метка | ${cmp.a.label} | ${cmp.b.label} |`);
  lines.push(`| Версия ядра | ${cmp.a.engine} | ${cmp.b.engine} |`);
  lines.push(`| Модель | ${cmp.a.model} | ${cmp.b.model} |`);
  lines.push(`| Чтение / планировщик / правка | ${cmp.a.profile.readingMode} / ${cmp.a.profile.planner ? 'да' : 'нет'} / ${cmp.a.profile.repair ? 'да' : 'нет'} | ${cmp.b.profile.readingMode} / ${cmp.b.profile.planner ? 'да' : 'нет'} / ${cmp.b.profile.repair ? 'да' : 'нет'} |`);
  lines.push(`| Источник | ${cmp.a.source} | ${cmp.b.source} |`);
  lines.push(`| Средний балл | ${pct(cmp.avgA)} | ${pct(cmp.avgB)} (${signed(cmp.avgDelta)}) |`, '');
  lines.push('## По метрикам', '', '| Метрика | Изменение |', '|---|---|');
  for (const m of Object.keys(METRIC_LABELS) as MetricName[]) {
    lines.push(`| ${METRIC_LABELS[m]} | ${signed(cmp.metricDeltas[m])} |`);
  }
  lines.push('', '## По делам', '', '| Дело | A | B | Δ | Критич. A→B | Итог |', '|---|---|---|---|---|---|');
  for (const r of cmp.cases) {
    lines.push(`| ${r.title} | ${pct(r.scoreA)} | ${pct(r.scoreB)} | ${signed(r.delta)} | ${r.criticalA}→${r.criticalB} | ${r.verdict} |`);
  }
  if (cmp.regressions.length) {
    lines.push('', '## Регрессии', '');
    for (const r of cmp.regressions) lines.push(`- **${r.title}**: ${pct(r.scoreA)} → ${pct(r.scoreB)}, критических ошибок ${r.criticalA}→${r.criticalB}.`);
  }
  if (cmp.improvements.length) {
    lines.push('', '## Улучшения', '');
    for (const r of cmp.improvements) lines.push(`- **${r.title}**: ${pct(r.scoreA)} → ${pct(r.scoreB)}.`);
  }
  lines.push('');
  return lines.join('\n');
}
