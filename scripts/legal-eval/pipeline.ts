import type { LawAct } from '../../src/types/legal';
import { READING_MODE_CHARS, buildLegalContext, type PlannerHints, type ReadingMode } from '../../src/utils/legalRetriever';
import { isProblemCitation, verifyCitationsAgainstPromptContext, type PassedArticleSegment } from '../../src/utils/citationVerifier';
import {
  ANALYSIS_RESPONSE_SCHEMA,
  buildAnalyzeUserPrompt,
  buildSystemInstruction,
  formatStructuredAnalysisToMarkdown,
  resolveGenerationProfile,
} from '../../server/legalPrompt';
import { repairCitationsIfNeeded } from '../../server/citationRepair';
import {
  PLANNER_RESPONSE_SCHEMA,
  buildPlannerPrompt,
  extractTableOfContents,
  parsePlannerOutput,
} from '../../server/legalPlanner';
import type { LlmGenerateParams, LlmGenerateResult } from '../../server/llm/types';
import { flattenForEval } from './metrics';
import type { AnswerArtifact, EvalCase } from './types';

export type GenerateFn = (params: LlmGenerateParams) => Promise<LlmGenerateResult>;

export interface PipelineOptions {
  readingMode: ReadingMode;
  planner: boolean;
  repair: boolean;
  generate: GenerateFn;
}

export interface PipelineOutput {
  answer: AnswerArtifact;
  selectedArticles: PassedArticleSegment[];
  contextMode: 'full' | 'selected';
}

/**
 * Повторяет шаги /api/analyze из server.ts (контекст → планировщик → промпт → генерация → проверка ссылок → правка),
 * но без авторизации, Firestore и лимитов. Любое изменение шагов в server.ts нужно отразить здесь.
 */
export async function runPipeline(
  c: EvalCase,
  acts: LawAct[],
  options: PipelineOptions,
): Promise<PipelineOutput> {
  const started = Date.now();
  const queryText = `${c.query}\n${c.extraNotes || ''}`;
  const maxContextChars = READING_MODE_CHARS[options.readingMode];
  let contextResult = buildLegalContext(acts, queryText, { maxContextChars });
  let plannerHints: PlannerHints | null = null;
  let promptTokens = 0;
  let outputTokens = 0;

  if (options.planner && contextResult.mode !== 'full' && contextResult.tableOfContentsIncluded) {
    try {
      const toc = extractTableOfContents(contextResult.contextText);
      if (toc) {
        const planned = await options.generate({
          prompt: buildPlannerPrompt(toc, queryText),
          thinking: 'LOW',
          maxOutputTokens: 4096,
          temperature: 0.1,
          responseMimeType: 'application/json',
          responseSchema: PLANNER_RESPONSE_SCHEMA,
          tier: 'check',
          allowExternal: true,
        });
        promptTokens += planned.usage.promptTokens;
        outputTokens += planned.usage.candidatesTokens;
        plannerHints = parsePlannerOutput(planned.text);
        if (plannerHints) {
          contextResult = buildLegalContext(acts, queryText, { maxContextChars, plannerHints });
        }
      }
    } catch {
      // планировщик необязателен — как и на сервере
    }
  }

  const system = buildSystemInstruction(c.mode, '', null);
  const prompt = buildAnalyzeUserPrompt({
    legalContextText: contextResult.contextText,
    userQuery: c.query,
    extraNotes: c.extraNotes || '',
  });
  const profile = resolveGenerationProfile(c.mode, c.query);

  let result: LlmGenerateResult;
  let text: string;
  if (c.mode === 'analysis') {
    try {
      result = await options.generate({
        system,
        prompt,
        thinking: profile.thinking,
        maxOutputTokens: profile.maxOutputTokens,
        temperature: profile.temperature,
        responseMimeType: 'application/json',
        responseSchema: ANALYSIS_RESPONSE_SCHEMA,
        tier: 'main',
        allowExternal: true,
      });
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status !== 400) throw err;
      result = await options.generate({
        system, prompt, thinking: profile.thinking, maxOutputTokens: profile.maxOutputTokens,
        temperature: profile.temperature, tier: 'main', allowExternal: true,
      });
    }
    text = formatStructuredAnalysisToMarkdown(result.text) || result.text;
  } else {
    result = await options.generate({
      system, prompt, thinking: profile.thinking, maxOutputTokens: profile.maxOutputTokens,
      temperature: profile.temperature, tier: 'main', allowExternal: true,
    });
    text = result.text;
  }
  promptTokens += result.usage.promptTokens;
  outputTokens += result.usage.candidatesTokens;

  let repaired = false;
  if (options.repair) {
    const allSegments = flattenForEval(acts);
    const verified = verifyCitationsAgainstPromptContext(text, contextResult.selectedArticles, {
      allArticles: allSegments,
    });
    if (verified.some(isProblemCitation)) {
      const outcome = await repairCitationsIfNeeded({
        text,
        verified,
        selectedArticles: contextResult.selectedArticles,
        allSegments,
        system,
        enabled: true,
        run: ({ system: s, prompt: p, compactPromptBuilder }) =>
          options.generate({
            system: s, prompt: p, thinking: 'MEDIUM', maxOutputTokens: 9000, temperature: 0.1,
            tier: 'main', allowExternal: true, compactPromptBuilder,
          }),
      });
      if (outcome.result) {
        promptTokens += outcome.result.usage.promptTokens;
        outputTokens += outcome.result.usage.candidatesTokens;
      }
      if (outcome.repaired) {
        text = outcome.text;
        repaired = true;
      }
    }
  }

  return {
    answer: {
      text,
      passedNormIds: contextResult.selectedArticles.map((a) => a.normId || `${a.shortCode}:${a.articleNumber}`),
      meta: {
        provider: result.meta.provider,
        model: result.meta.model,
        promptTokens,
        outputTokens,
        repaired,
        latencyMs: Date.now() - started,
      },
    },
    selectedArticles: contextResult.selectedArticles,
    contextMode: contextResult.mode,
  };
}
