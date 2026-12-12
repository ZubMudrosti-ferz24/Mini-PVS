/**
 * Оценка юридического ядра Mini-PVS.
 *
 *   npm run eval:legal -- list
 *   npm run eval:legal -- run --label baseline --answers scripts/legal-eval/fixtures/good     (готовые ответы, без сети)
 *   npm run eval:legal -- run --label nvidia-balanced --live [--reading-mode balanced] [--no-planner] [--no-repair] [--priority nvidia,gemini-3.8-flash] [--judge]
 *   npm run eval:legal -- retrieval [--budgets 6000,15000,52000]
 *   npm run eval:legal -- compare eval-results/A/results.json eval-results/B/results.json
 *   npm run eval:legal -- report eval-results/A/results.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseReadingMode, READING_MODE_CHARS } from '../../src/utils/legalRetriever';
import { BUILTIN_CORPUS_DIR, loadCorpus } from './corpus';
import { compareRuns, renderComparisonMarkdown } from './compare';
import { renderReportMarkdown, topErrorThemes } from './report';
import { evaluateRetrieval } from './retrievalEval';
import { actsForCase, readCases, runEvaluation } from './runner';
import type { GenerateFn } from './pipeline';
import type { RunResult } from './types';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CASES_DIR = path.join(HERE, 'cases');
const DEFAULT_OUT = path.resolve(process.cwd(), 'eval-results');

interface Args {
  cmd: string;
  positional: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): Args {
  const [cmd = 'help', ...rest] = argv;
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = rest[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else flags[key] = true;
    } else positional.push(a);
  }
  return { cmd, positional, flags };
}

function str(v: string | boolean | undefined): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function readRun(file: string): RunResult {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as RunResult;
}

async function makeLiveGenerate(priority?: string[]): Promise<GenerateFn> {
  const { generateWithRouter, loadLlmConfig } = await import('../../server/llm');
  const config = loadLlmConfig();
  if (priority && priority.length) {
    config.priorityMain = priority;
    config.priorityFallback = priority;
    config.priorityCheck = priority;
  }
  return (params) => generateWithRouter(params, { config });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const casesDir = str(args.flags.cases) ? path.resolve(str(args.flags.cases)!) : DEFAULT_CASES_DIR;
  const only = str(args.flags.only)?.split(',').map((s) => s.trim()).filter(Boolean);

  if (args.cmd === 'list') {
    for (const c of readCases(casesDir, only)) {
      console.log(`${c.id}  [${c.status ?? 'ready'}]  ${c.title}`);
    }
    return;
  }

  if (args.cmd === 'compare') {
    const [fa, fb] = args.positional;
    if (!fa || !fb) throw new Error('Использование: compare <A/results.json> <B/results.json>');
    const md = renderComparisonMarkdown(compareRuns(readRun(fa), readRun(fb)));
    const out = str(args.flags.out);
    if (out) fs.writeFileSync(out, md);
    console.log(md);
    return;
  }

  if (args.cmd === 'report') {
    const [f] = args.positional;
    if (!f) throw new Error('Использование: report <results.json>');
    console.log(renderReportMarkdown(readRun(f)));
    return;
  }

  const lawsDir = str(args.flags['laws-dir']) ? path.resolve(str(args.flags['laws-dir'])!) : BUILTIN_CORPUS_DIR;
  const acts = loadCorpus(lawsDir);
  const cases = readCases(casesDir, only);

  if (args.cmd === 'retrieval') {
    const budgets = (str(args.flags.budgets) || `6000,15000,${READING_MODE_CHARS.economy},${READING_MODE_CHARS.balanced}`)
      .split(',').map((s) => Number(s.trim())).filter((n) => n > 0);
    console.log(`Подбор норм без нейросети (найдено нужных норм из требуемых; «отбор» = вся база не помещается):`);
    for (const c of cases) {
      const row = budgets.map((b) => {
        const r = evaluateRetrieval(c, actsForCase(c, acts), { maxContextChars: b });
        return `${b}: ${r.requiredFound}/${r.requiredTotal}${r.mode === 'full' ? ' (вся база)' : ''}${r.missing.length ? ` нет ${r.missing.join(',')}` : ''}`;
      });
      console.log(`- ${c.id}\n    ${row.join('\n    ')}`);
    }
    return;
  }

  if (args.cmd === 'run') {
    const label = str(args.flags.label) || 'run';
    const live = Boolean(args.flags.live);
    const answersDir = str(args.flags.answers) ? path.resolve(str(args.flags.answers)!) : undefined;
    if (!live && !answersDir) throw new Error('Укажите --live (запрос к нейросети) или --answers <папка с ответами>.');
    const priority = str(args.flags.priority)?.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    const generate = live || args.flags.judge ? await makeLiveGenerate(priority) : undefined;
    const result = await runEvaluation({
      cases,
      acts,
      label,
      model: live ? (priority?.join(',') || 'по приоритету сервера (LLM_PRIORITY_MAIN)') : 'готовые ответы',
      source: live ? 'live' : 'replay',
      profile: {
        readingMode: parseReadingMode(str(args.flags['reading-mode'])),
        planner: !args.flags['no-planner'],
        repair: !args.flags['no-repair'],
      },
      answersDir,
      generate,
      judge: Boolean(args.flags.judge),
      notes: str(args.flags.notes),
    });
    const outDir = path.join(str(args.flags.out) ? path.resolve(str(args.flags.out)!) : DEFAULT_OUT, result.run.runId);
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(result, null, 2));
    fs.writeFileSync(path.join(outDir, 'report.md'), renderReportMarkdown(result));
    console.log(renderReportMarkdown(result).split('\n## Разбор по делам')[0]);
    console.log('Частые темы ошибок:');
    for (const t of topErrorThemes(result)) console.log(`  ${t.count}× ${t.theme}`);
    console.log(`\nФайлы: ${outDir}/results.json, report.md`);
    process.exitCode = result.summary.critical > 0 || result.summary.passed < result.summary.total ? 1 : 0;
    return;
  }

  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0].replace('/**', '').trim());
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(2);
});
