import { METRIC_LABELS, type CaseResult, type MetricName, type RunResult } from './types';

const pct = (v: number | null) => (v === null ? 'н/п' : `${Math.round(v * 100)}%`);
const SEV: Record<string, string> = { critical: 'КРИТИЧНО', major: 'существенно', minor: 'замечание' };

function caseSection(c: CaseResult): string {
  const out: string[] = [];
  const flag = c.status === 'template' ? ' (заготовка: подставьте реальный текст дела)' : '';
  out.push(`### ${c.title}${flag}`, '');
  out.push(`Итог: **${pct(c.score)}** — ${c.pass ? 'зачтено' : 'НЕ зачтено'}. Ссылок: ${c.citations.total}, дословно: ${c.citations.verbatim}, проблемных: ${c.citations.problems}.`);
  if (c.meta?.model) out.push(`Модель: ${c.meta.provider || '?'} / ${c.meta.model}${c.meta.repaired ? ' (ссылки исправлены автоматически)' : ''}.`);
  out.push('', '| Метрика | Оценка | Заметки |', '|---|---|---|');
  for (const m of Object.keys(METRIC_LABELS) as MetricName[]) {
    out.push(`| ${METRIC_LABELS[m]} | ${pct(c.metrics[m].score)} | ${c.metrics[m].notes.join('; ') || ''} |`);
  }
  if (c.retrieval) {
    const r = c.retrieval;
    out.push('', `Подбор норм (до нейросети): режим «${r.mode === 'full' ? 'вся база' : 'отбор'}», бюджет ${r.maxContextChars.toLocaleString('ru-RU')} симв., найдено ${r.requiredFound} из ${r.requiredTotal}${r.missing.length ? `, не попали: ${r.missing.join(', ')}` : ''}${r.partial.length ? `, поданы не целиком: ${r.partial.join(', ')}` : ''}.`);
  }
  if (c.errors.length) {
    out.push('', 'Ошибки:');
    for (const e of c.errors) {
      out.push(`- [${SEV[e.severity]}] ${METRIC_LABELS[e.metric]}: ${e.message}${e.evidence ? `\n  > ${e.evidence.replace(/\n/g, ' ')}` : ''}`);
    }
  }
  if (c.judge) {
    out.push('', `Оценка судьи-нейросети (${c.judge.model || '?'}, шкала 1–5): ` + Object.entries(c.judge.scores).map(([k, v]) => `${k}=${v}`).join(', '));
    if (c.judge.summary) out.push(`> ${c.judge.summary}`);
    for (const i of c.judge.issues) out.push(`- (судья) ${i}`);
  }
  if (!c.pass && c.excerpt) {
    out.push('', '<details><summary>Начало проблемного ответа</summary>', '', '```', c.excerpt, '```', '</details>');
  }
  out.push('');
  return out.join('\n');
}

export function renderReportMarkdown(r: RunResult): string {
  const out: string[] = [];
  out.push(`# Отчёт оценки юридического ядра: ${r.run.label}`, '');
  out.push(`- Версия ядра: \`${r.run.engine}\``);
  out.push(`- Модель: ${r.run.model}; источник ответов: ${r.run.source}`);
  out.push(`- Режим чтения: ${r.run.profile.readingMode}; планировщик: ${r.run.profile.planner ? 'да' : 'нет'}; автоисправление ссылок: ${r.run.profile.repair ? 'да' : 'нет'}`);
  out.push(`- Дата: ${r.run.createdAt}`);
  if (r.run.notes) out.push(`- Примечание: ${r.run.notes}`);
  out.push('', '## Сводка', '');
  out.push(`Средний балл: **${pct(r.summary.avgScore)}**. Зачтено ${r.summary.passed} из ${r.summary.total}. Критических ошибок: **${r.summary.critical}**.`, '');
  out.push('| Метрика | Среднее |', '|---|---|');
  for (const m of Object.keys(METRIC_LABELS) as MetricName[]) out.push(`| ${METRIC_LABELS[m]} | ${pct(r.summary.byMetric[m])} |`);
  out.push('', '## Таблица дел', '', '| Дело | Балл | Зачёт | Критич. | Ошибок |', '|---|---|---|---|---|');
  for (const c of r.cases) {
    out.push(`| ${c.title} | ${pct(c.score)} | ${c.pass ? 'да' : 'нет'} | ${c.errors.filter((e) => e.severity === 'critical').length} | ${c.errors.length} |`);
  }
  const problem = r.cases.filter((c) => !c.pass);
  out.push('', `## Проблемные ответы (${problem.length})`, '');
  if (problem.length === 0) out.push('Все ответы зачтены.', '');
  else {
    for (const c of problem) {
      const top = c.errors.slice(0, 3).map((e) => e.message).join(' ');
      out.push(`- **${c.title}** (${pct(c.score)}): ${top}`);
    }
    out.push('');
  }
  out.push('## Разбор по делам', '');
  for (const c of r.cases) out.push(caseSection(c));
  return out.join('\n');
}

/** Частые типы ошибок по запуску: помогает выбрать следующий этап доработки. */
export function topErrorThemes(r: RunResult): Array<{ theme: string; count: number }> {
  const counts = new Map<string, number>();
  for (const c of r.cases) {
    for (const e of c.errors) {
      const key = `${METRIC_LABELS[e.metric]}: ${e.message.replace(/[«»"].*$/, '').replace(/[A-ZА-Я]+:ст\.\S+/g, '…').replace(/\s+/g, ' ').slice(0, 70)}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  return Array.from(counts, ([theme, count]) => ({ theme, count })).sort((a, b) => b.count - a.count).slice(0, 10);
}
