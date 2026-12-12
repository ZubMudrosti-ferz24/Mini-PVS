import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import type { LawAct } from '../../src/types/legal';
import { READING_MODE_CHARS, type ReadingMode } from '../../src/utils/legalRetriever';
import type { PassedArticleSegment } from '../../src/utils/citationVerifier';
import { evaluateAnswer, flattenForEval } from './metrics';
import { evaluateRetrieval } from './retrievalEval';
import { judgeAnswer } from './judge';
import { runPipeline, type GenerateFn } from './pipeline';
import {
  METRIC_WEIGHTS,
  type AnswerArtifact,
  type CaseResult,
  type EvalCase,
  type MetricName,
  type RunInfo,
  type RunResult,
} from './types';

export const ENGINE_NAME = 'legal-core';

export function readCases(dir: string, only?: string[]): EvalCase[] {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  const cases = files.map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as EvalCase);
  return only && only.length ? cases.filter((c) => only.includes(c.id)) : cases;
}

export function gitSha(): string | undefined {
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return undefined;
  }
}

export function actsForCase(c: EvalCase, all: LawAct[]): LawAct[] {
  if (!c.corpus || c.corpus.length === 0) return all;
  return all.filter((a) => c.corpus!.includes(a.shortCode));
}

/** Ответы из файлов: <dir>/<caseId>.md (текст) или <dir>/<caseId>.json ({text, meta, passedNormIds}). */
export function readAnswerFile(dir: string, caseId: string): AnswerArtifact | null {
  const jsonPath = path.join(dir, `${caseId}.json`);
  if (fs.existsSync(jsonPath)) return JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as AnswerArtifact;
  const mdPath = path.join(dir, `${caseId}.md`);
  if (fs.existsSync(mdPath)) return { text: fs.readFileSync(mdPath, 'utf8') };
  return null;
}

export interface RunOptions {
  cases: EvalCase[];
  acts: LawAct[];
  label: string;
  model: string;
  source: RunInfo['source'];
  profile: { readingMode: ReadingMode; planner: boolean; repair: boolean };
  /** Источник ответов: готовые файлы (replay/fixture). */
  answersDir?: string;
  /** Генерация через ядро (live). */
  generate?: GenerateFn;
  judge?: boolean;
  notes?: string;
}

function selectPassed(all: PassedArticleSegment[], answer: AnswerArtifact): PassedArticleSegment[] {
  if (!answer.passedNormIds || answer.passedNormIds.length === 0) return all;
  const ids = new Set(answer.passedNormIds);
  return all.filter((s) => (s.normId ? ids.has(s.normId) : false));
}

function lawExcerptFor(c: EvalCase, all: PassedArticleSegment[]): string {
  const wanted = new Set(c.expectations.requiredNorms.map((n) => `${n.act.toLowerCase()}|${n.article.toLowerCase()}`));
  return all
    .filter((s) => wanted.has(`${s.shortCode.toLowerCase()}|${s.articleNumber.replace(/^ст\.\s*/i, '').toLowerCase()}`))
    .map((s) => `[${s.shortCode} ${s.articleNumber}]\n${s.content}`)
    .join('\n\n')
    .slice(0, 12000);
}

export async function runEvaluation(opts: RunOptions): Promise<RunResult> {
  const results: CaseResult[] = [];
  for (const c of opts.cases) {
    const acts = actsForCase(c, opts.acts);
    const allSegments = flattenForEval(acts);
    let answer: AnswerArtifact | null = null;
    let passed = allSegments;
    let failure: string | undefined;

    try {
      if (opts.source === 'live') {
        if (!opts.generate) throw new Error('Для live-запуска нужна функция generate.');
        const out = await runPipeline(c, acts, { ...opts.profile, generate: opts.generate });
        answer = out.answer;
        passed = out.selectedArticles;
      } else {
        answer = opts.answersDir ? readAnswerFile(opts.answersDir, c.id) : null;
        if (!answer) failure = `Нет файла ответа для дела ${c.id} в ${opts.answersDir}.`;
        else passed = selectPassed(allSegments, answer);
      }
    } catch (err) {
      failure = `Сбой генерации: ${err instanceof Error ? err.message : String(err)}`;
    }

    const result = evaluateAnswer({
      evalCase: c,
      answer: answer || { text: '', meta: { error: failure } },
      passed,
      allSegments,
    });
    if (failure) {
      result.errors.unshift({ metric: 'citations', severity: 'critical', message: failure });
      result.pass = false;
    }

    result.retrieval = evaluateRetrieval(c, acts, {
      maxContextChars: READING_MODE_CHARS[opts.profile.readingMode],
    });

    if (opts.judge && opts.generate && answer?.text) {
      result.judge = await judgeAnswer(c, answer, lawExcerptFor(c, allSegments), opts.generate);
    }
    results.push(result);
  }

  const run: RunInfo = {
    runId: `${new Date().toISOString().replace(/[:.]/g, '-')}_${opts.label}`,
    label: opts.label,
    createdAt: new Date().toISOString(),
    gitSha: gitSha(),
    engine: `${ENGINE_NAME}@${gitSha() || 'unknown'}`,
    profile: opts.profile,
    model: opts.model,
    source: opts.source,
    notes: opts.notes,
  };
  return { run, cases: results, summary: summarize(results) };
}

export function summarize(cases: CaseResult[]): RunResult['summary'] {
  const base = cases;
  const byMetric = {} as Record<MetricName, number | null>;
  for (const m of Object.keys(METRIC_WEIGHTS) as MetricName[]) {
    const vals = base.map((c) => c.metrics[m].score).filter((v): v is number => v !== null);
    byMetric[m] = vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 1000) / 1000 : null;
  }
  return {
    avgScore: base.length ? Math.round((base.reduce((a, c) => a + c.score, 0) / base.length) * 1000) / 1000 : 0,
    passed: base.filter((c) => c.pass).length,
    total: base.length,
    critical: base.reduce((a, c) => a + c.errors.filter((e) => e.severity === 'critical').length, 0),
    byMetric,
  };
}
