#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

function usage() {
  console.error('Usage: node scripts/legal-eval.mjs <answers.json> [--out report.json]');
  process.exit(2);
}

const args = process.argv.slice(2);
const inputPath = args.find((arg) => !arg.startsWith('--'));
if (!inputPath) usage();
const outIndex = args.indexOf('--out');
const outputPath = outIndex >= 0 ? args[outIndex + 1] : null;
if (outIndex >= 0 && !outputPath) usage();

const fixturePath = resolve('tests/legal-eval/cases.json');
const answersPath = resolve(inputPath);
let cases;
let answers;
try {
  cases = JSON.parse(readFileSync(fixturePath, 'utf8'));
  answers = JSON.parse(readFileSync(answersPath, 'utf8'));
} catch (error) {
  console.error(`Could not read evaluation data: ${error.message}`);
  process.exit(2);
}
if (!Array.isArray(cases) || !Array.isArray(answers)) {
  console.error('Both fixture and answers must be JSON arrays.');
  process.exit(2);
}

const normalize = (value) => String(value ?? '').toLocaleLowerCase('ru-RU').replace(/ё/g, 'е');
const answerById = new Map(answers.map((item) => [item.caseId, item]));
const results = [];

for (const scenario of cases) {
  const submitted = answerById.get(scenario.id);
  const answer = normalize(submitted?.answer);
  const checks = [];
  for (const phrase of scenario.rubric?.mustMention ?? []) {
    const ok = normalize(phrase.anyOf?.join(' ') ?? '').length === 0
      ? false
      : phrase.anyOf.some((candidate) => answer.includes(normalize(candidate)));
    checks.push({ id: phrase.id, type: 'mustMention', passed: ok, detail: ok ? 'required concept found' : 'required concept missing' });
  }
  for (const phrase of scenario.rubric?.mustNotAssert ?? []) {
    const found = phrase.anyOf.some((candidate) => {\n      const needle = normalize(candidate);\n      let index = answer.indexOf(needle);\n      while (index >= 0) {\n        const prefix = answer.slice(Math.max(0, index - 36), index);\n        if (!/(?:не\\s+|не\\s+означает\\s+|нельзя\\s+утверждать\\s+|не\\s+позволяет\\s+считать\\s+)$/i.test(prefix)) return true;\n        index = answer.indexOf(needle, index + needle.length);\n      }\n      return false;\n    });
    checks.push({ id: phrase.id, type: 'mustNotAssert', passed: !found, detail: found ? 'prohibited categorical assertion found' : 'no prohibited assertion found' });
  }
  const passed = checks.filter((check) => check.passed).length;
  results.push({
    caseId: scenario.id,
    title: scenario.title,
    answerProvided: Boolean(submitted?.answer),
    passed,
    total: checks.length,
    scorePercent: checks.length ? Math.round((passed / checks.length) * 100) : 0,
    checks,
  });
}

const unknownAnswers = answers.filter((item) => !cases.some((scenario) => scenario.id === item.caseId)).map((item) => item.caseId);
const totalPassed = results.reduce((sum, result) => sum + result.passed, 0);
const totalChecks = results.reduce((sum, result) => sum + result.total, 0);
const report = {
  generatedAt: new Date().toISOString(),
  fixture: 'tests/legal-eval/cases.json',
  summary: {
    scenarios: results.length,
    answersProvided: results.filter((result) => result.answerProvided).length,
    passed: totalPassed,
    checks: totalChecks,
    scorePercent: totalChecks ? Math.round((totalPassed / totalChecks) * 100) : 0,
    unknownAnswerIds: unknownAnswers,
  },
  results,
};

const json = JSON.stringify(report, null, 2);
if (outputPath) writeFileSync(resolve(outputPath), json + '\n');
console.log(json);
if (results.some((result) => !result.answerProvided) || totalPassed !== totalChecks || unknownAnswers.length) {
  process.exitCode = 1;
}
