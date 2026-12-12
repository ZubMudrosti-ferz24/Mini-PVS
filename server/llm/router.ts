import { isForbiddenPaidModel, loadLlmConfig, normalizeModelName } from './config';
import {
  callGeminiProvider,
  callGeminiStreamProvider,
  callOpenAiCompatibleProvider,
  callOpenAiStreamProvider,
  classifyProviderError,
  estimateInputTokens,
  ProviderStreamAbortedError,
  sanitizeTextForExternalProvider,
} from './providers';
import { isQuarantined, markQuarantined } from './quarantine';
import { acquireSlotSemaphore } from './semaphore';
import type {
  ExternalSlotConfig,
  LlmConfig,
  LlmGenerateParams,
  LlmGenerateResult,
  LlmStreamCallbacks,
  ProviderType,
} from './types';

export class LlmClientFatalError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export class LlmExhaustedError extends Error {
  status: number;
  warnings: string[];
  constructor(message: string, status: number = 503, warnings: string[] = []) {
    super(message);
    this.status = status;
    this.warnings = warnings;
  }
}

interface CandidateStep {
  providerType: ProviderType;
  providerLabel: string;
  model: string;
  quarantineKey: string;
  apiKey?: string;
  slot?: ExternalSlotConfig;
  retries: number;
}

export interface RouterDeps {
  config?: LlmConfig;
  callGemini?: typeof callGeminiProvider;
  callGeminiStream?: typeof callGeminiStreamProvider;
  callOpenAi?: typeof callOpenAiCompatibleProvider;
  callOpenAiStream?: typeof callOpenAiStreamProvider;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const DEFAULT_RETRY_DELAYS_MS = [1000, 3000];

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Generation stopped.', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Generation stopped.', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function sleepWithAbort(sleep: (ms: number) => Promise<void>, ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new DOMException('Generation stopped.', 'AbortError'));
  if (sleep === defaultSleep) return defaultSleep(ms, signal);
  if (!signal) return sleep(ms);
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new DOMException('Generation stopped.', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    sleep(ms).then(
      () => { signal.removeEventListener('abort', onAbort); resolve(); },
      (error) => { signal.removeEventListener('abort', onAbort); reject(error); },
    );
  });
}

function externalSlotConcurrencyKey(slot: ExternalSlotConfig): string {
  let host = '';
  try { host = new URL(slot.baseUrl).hostname.toLowerCase(); } catch { host = slot.baseUrl.toLowerCase(); }
  // Hash the API key so two configured slots sharing the same gateway credential
  // share one process-local concurrency budget without retaining the secret as a Map key.
  let hash = 2166136261;
  for (let i = 0; i < slot.apiKey.length; i++) {
    hash = Math.imul(hash ^ slot.apiKey.charCodeAt(i), 16777619);
  }
  return `external-api:${host}:${(hash >>> 0).toString(36)}`;
}

function slotMatchesTier(slot: ExternalSlotConfig, tier: LlmGenerateParams['tier']): boolean {
  if (!slot.configured) return false;
  if (tier === 'check') {
    return slot.role === 'checker' || slot.role === 'both';
  }
  return slot.role === 'writer' || slot.role === 'both';
}

function priorityRank(step: CandidateStep, priority: string[]): number {
  const candidates = [
    step.model.toLowerCase(),
    step.providerLabel.toLowerCase(),
    providerFamily(step.providerLabel, step.slot),
    step.slot ? `ext${step.slot.slot}` : '',
    step.slot?.baseUrl.toLowerCase().includes('cloudflare') ? 'cloudflare' : '',
  ].filter(Boolean);
  for (let i = 0; i < priority.length; i++) {
    const wanted = priority[i].toLowerCase();
    if (candidates.some((candidate) => candidate === wanted || candidate.includes(wanted))) {
      return i;
    }
  }
  return Number.MAX_SAFE_INTEGER;
}

function applyPriority(steps: CandidateStep[], config: LlmConfig, tier: LlmGenerateParams['tier']): CandidateStep[] {
  const priority = tier === 'check'
    ? config.priorityCheck || []
    : tier === 'fallback'
      ? config.priorityFallback || []
      : config.priorityMain || [];
  if (!priority.length) return steps;
  return steps
    .map((step, index) => ({ step, index, rank: priorityRank(step, priority) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ step }) => step);
}


const KNOWN_PROVIDER_FAMILIES: Array<[string, RegExp]> = [
  ['google', /google|generativelanguage|aiplatform|gemini/],
  ['nvidia', /(?:^|[.\\s/_-])nvidia(?:$|[.\\s/_-])|integrate\\.api\\.nvidia/],
  ['mistral', /mistral/],
  ['groq', /groq/],
  ['cerebras', /cerebras/],
  ['cloudflare', /cloudflare/],
  ['openrouter', /openrouter/],
  ['together', /together/],
  ['fireworks', /fireworks/],
  ['deepseek', /deepseek/],
  ['cohere', /cohere/],
  ['perplexity', /perplexity/],
  ['xai', /(?:^|[.\\s/_-])xai(?:$|[.\\s/_-])|x\\.ai/],
  ['openai', /(?:^|[.\\s/_-])openai(?:$|[.\\s/_-])/],
];

function knownProviderFamily(value: string): string | undefined {
  return KNOWN_PROVIDER_FAMILIES.find(([, pattern]) => pattern.test(value.toLowerCase()))?.[0];
}

function modelProviderFamily(model: string): string | undefined {
  const normalized = model.toLowerCase();
  if (/^(?:gemini|gemma)-/.test(normalized)) return 'google';
  if (/^(?:nvidia\\/)?(?:nemotron|llama-nemotron)/.test(normalized)) return 'nvidia';
  if (/^(?:mistral|mixtral|codestral|ministral|devstral)/.test(normalized)) return 'mistral';
  if (/^grok-/.test(normalized)) return 'xai';
  if (/^(?:gpt-|o[134](?:-|$)|chatgpt)/.test(normalized)) return 'openai';
  if (/^deepseek-/.test(normalized)) return 'deepseek';
  return undefined;
}

function providerFamily(providerLabel: string, slot?: ExternalSlotConfig): string {
  const host = slot
    ? (() => { try { return new URL(slot.baseUrl).hostname.toLowerCase(); } catch { return ''; } })()
    : '';
  const label = slot?.name.toLowerCase() || providerLabel.toLowerCase();
  // Known gateway identity wins; for unknown custom proxies, infer a well-known
  // model family to avoid falsely treating a proxied Gemini/Mistral model as independent.
  return knownProviderFamily(host) || knownProviderFamily(label) ||
    (slot ? modelProviderFamily(slot.model) : undefined) || host || label || 'unknown-external';
}

function buildCandidates(
  config: LlmConfig,
  params: LlmGenerateParams,
): CandidateStep[] {
  const steps: CandidateStep[] = [];
  const seen = new Set<string>();

  const pushStep = (step: CandidateStep) => {
    const dedupeKey = `${step.providerType}:${step.quarantineKey}:${normalizeModelName(step.model)}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    steps.push(step);
  };

  const addGeminiSteps = (models: Array<{ model: string; primaryRetries: number }>) => {
    for (const item of models) {
      if (config.geminiApiKey) {
        pushStep({
          providerType: 'gemini',
          providerLabel: 'Gemini',
          model: item.model,
          quarantineKey: `gemini:primary:${normalizeModelName(item.model)}`,
          apiKey: config.geminiApiKey,
          retries: item.primaryRetries,
        });
      }
      if (config.geminiApiKeyBackup) {
        pushStep({
          providerType: 'gemini-backup',
          providerLabel: 'Gemini (резервный ключ)',
          model: item.model,
          quarantineKey: `gemini:backup:${normalizeModelName(item.model)}`,
          apiKey: config.geminiApiKeyBackup,
          retries: 0,
        });
      }
    }
  };

  const addExternalSteps = (familyFilter?: (family: string) => boolean) => {
    if (!params.allowExternal) return;
    for (const slot of config.externalSlots) {
      if (!slotMatchesTier(slot, params.tier)) continue;
      if (familyFilter && !familyFilter(providerFamily(slot.name, slot))) continue;
      pushStep({
        providerType: 'openai-compatible',
        providerLabel: slot.name,
        model: slot.model,
        quarantineKey: `ext:${slot.slot}:${normalizeModelName(slot.model)}`,
        slot,
        retries: 0,
      });
    }
  };

  if (params.tier === 'check') {
    const writerLabel = params.preferDifferentFromProvider;
    if (writerLabel && params.allowExternal) {
      const exactNameMatches = config.externalSlots.filter((slot) =>
        slot.name.toLowerCase() === writerLabel.toLowerCase(),
      );
      const exactModelMatches = config.externalSlots.filter((slot) =>
        slot.model.toLowerCase() === writerLabel.toLowerCase(),
      );
      const writerSlot = exactNameMatches.length === 1
        ? exactNameMatches[0]
        : exactNameMatches.length === 0 && exactModelMatches.length === 1
          ? exactModelMatches[0]
          : undefined;
      const writerFamily = providerFamily(writerLabel, writerSlot);
      // Provider independence is the outer ordering constraint. Honor priorityCheck
      // inside the independent group and again in the same-family fallback group.
      const independentStart = steps.length;
      addExternalSteps((family) => family !== writerFamily);
      addGeminiSteps([
        { model: config.modelCheck, primaryRetries: 1 },
        { model: config.modelFallback, primaryRetries: 0 },
      ]);
      const independent = applyPriority(steps.splice(independentStart), config, 'check');
      const sameFamilyStart = steps.length;
      addExternalSteps((family) => family === writerFamily);
      const sameFamily = applyPriority(steps.splice(sameFamilyStart), config, 'check');
      return [...independent, ...sameFamily];
    }

    addGeminiSteps([
      { model: config.modelCheck, primaryRetries: 1 },
      { model: config.modelFallback, primaryRetries: 0 },
    ]);
    addExternalSteps();
    return applyPriority(steps, config, params.tier);
  }

  if (params.tier === 'fallback') {
    addGeminiSteps([
      { model: config.modelFallback, primaryRetries: 1 },
      { model: config.modelMain, primaryRetries: 0 },
    ]);
    addExternalSteps();
    return applyPriority(steps, config, params.tier);
  }

  // Default: tier === 'main'
  addGeminiSteps([
    { model: config.modelMain, primaryRetries: 2 },
    { model: config.modelFallback, primaryRetries: 0 },
  ]);
  addExternalSteps();

  return applyPriority(steps, config, params.tier);
}

function formatFatalClientError(status: number | undefined, rawMessage: string): string {
  if (status === 401 || status === 403) {
    return 'Ошибка авторизации API-ключа (401/403). Проверьте корректность ключа в настройках сервера.';
  }
  return `Некорректный запрос к модели (400): ${rawMessage}`;
}

export async function generateWithRouter(
  params: LlmGenerateParams,
  deps: RouterDeps = {},
): Promise<LlmGenerateResult> {
  const config = deps.config || loadLlmConfig();
  const callGemini = deps.callGemini || callGeminiProvider;
  const callOpenAi = deps.callOpenAi || callOpenAiCompatibleProvider;
  const sleep = deps.sleep || defaultSleep;
  const now = deps.now || Date.now;

  const candidates = buildCandidates(config, params);
  if (candidates.length === 0) {
    throw new LlmExhaustedError(
      'Ключ GEMINI_API_KEY не задан на сервере. Укажите его в переменных окружения.',
      500,
    );
  }

  const ownerWarnings: string[] = [];
  const attempted: string[] = [];
  const primaryCandidate = candidates[0];
  let hadAnyRateLimitOrQuota = false;
  let hadGeminiRateLimit = false;

  for (const step of candidates) {
    if (params.signal?.aborted) {
      throw new DOMException('Генерация остановлена пользователем.', 'AbortError');
    }
    if (isForbiddenPaidModel(step.model)) {
      ownerWarnings.push(
        `Модель ${step.model} запрещена в бесплатном режиме и была пропущена.`,
      );
      continue;
    }

    if (isQuarantined(step.quarantineKey, now())) {
      continue;
    }

    let systemToSend = params.system;
    let promptToSend = params.prompt;
    let usedCompactPrompt = false;

    if (step.providerType === 'openai-compatible' && step.slot) {
      systemToSend = systemToSend
        ? sanitizeTextForExternalProvider(systemToSend)
        : undefined;
      promptToSend = sanitizeTextForExternalProvider(promptToSend);

      let estTokens = estimateInputTokens(systemToSend, promptToSend);
      if (estTokens > step.slot.maxInputTokens && params.compactPromptBuilder) {
        const compacted = params.compactPromptBuilder(step.slot.maxInputTokens);
        if (compacted) {
          systemToSend = compacted.system
            ? sanitizeTextForExternalProvider(compacted.system)
            : undefined;
          promptToSend = sanitizeTextForExternalProvider(compacted.prompt);
          estTokens = estimateInputTokens(systemToSend, promptToSend);
          usedCompactPrompt = estTokens <= step.slot.maxInputTokens;
        }
      }

      if (estTokens > step.slot.maxInputTokens) {
        ownerWarnings.push(
          `Слот ${step.providerLabel} пропущен: объём запроса (~${estTokens} токенов) превышает лимит слота (${step.slot.maxInputTokens}).`,
        );
        continue;
      }
    }

    const totalAttemptsForStep = 1 + Math.max(0, step.retries);
    for (let attemptIdx = 0; attemptIdx < totalAttemptsForStep; attemptIdx++) {
      attempted.push(`${step.providerLabel}:${step.model}`);
      try {
        const releaseSlot = step.slot
          ? await acquireSlotSemaphore(externalSlotConcurrencyKey(step.slot), step.slot.maxConcurrentRequests ?? 2, params.signal)
          : undefined;
        let result: Awaited<ReturnType<typeof callOpenAi>>;
        try {
          if (params.signal?.aborted) throw new DOMException('Generation stopped.', 'AbortError');
          result = await (
            step.providerType === 'openai-compatible' && step.slot
              ? callOpenAi({
                  slot: step.slot,
                  system: systemToSend,
                  prompt: promptToSend,
                  maxOutputTokens: params.maxOutputTokens,
                  temperature: params.temperature,
                  timeoutMs: params.timeoutMs,
                  responseMimeType: params.responseMimeType,
                  responseSchema: params.responseSchema,
                  signal: params.signal,
                })
              : callGemini({
                  apiKey: step.apiKey || '',
                  model: step.model,
                  system: systemToSend,
                  prompt: promptToSend,
                  thinking: params.thinking,
                  maxOutputTokens: params.maxOutputTokens,
                  temperature: params.temperature,
                  responseMimeType: params.responseMimeType,
                  responseSchema: params.responseSchema,
                  signal: params.signal,
                })
          );
        } finally {
          releaseSlot?.();
        }

        const isPrimaryCandidate =
          step.providerType === primaryCandidate.providerType &&
          step.slot?.slot === primaryCandidate.slot?.slot &&
          normalizeModelName(step.model) === normalizeModelName(primaryCandidate.model);

        return {
          text: result.text,
          usage: result.usage,
          meta: {
            provider: step.providerLabel,
            providerType: step.providerType,
            slot: step.slot?.slot,
            model: step.model,
            fallbackUsed: !isPrimaryCandidate,
            externalUsed: step.providerType === 'openai-compatible',
            warning: ownerWarnings.length > 0 ? ownerWarnings.join(' ') : undefined,
            attempted,
            hadRateLimit429: hadGeminiRateLimit,
            compacted: usedCompactPrompt,
          },
        };
      } catch (err) {
        if (params.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
          throw new DOMException('Генерация остановлена пользователем.', 'AbortError');
        }
        const classified = classifyProviderError(err);
        // Diagnostic: shows in Render Logs why a model was skipped (no keys or prompts are logged).
        console.warn(
          `[LLM] ${step.providerLabel}:${step.model} попытка ${attemptIdx + 1}/${totalAttemptsForStep} не удалась: ${classified.kind}${classified.status ? ` (${classified.status})` : ''} - ${String(classified.message).slice(0, 300)}`,
        );

        if (classified.kind === 'client_fatal') {
          throw new LlmClientFatalError(
            classified.status || 400,
            formatFatalClientError(classified.status, classified.message),
          );
        }

        if (classified.kind === 'billing_required') {
          ownerWarnings.push(
            `Модель ${step.model} требует платный тариф и пропущена.`,
          );
          markQuarantined(step.quarantineKey, {
            isDaily: true,
            reason: classified.message,
            nowMs: now(),
          });
          break;
        }

        if (classified.kind === 'not_found') {
          ownerWarnings.push(
            `Модель ${step.model} не найдена (404). Проверьте имя модели в Secrets.`,
          );
          break;
        }

        if (classified.kind === 'rate_limit' || classified.kind === 'daily_quota') {
          hadAnyRateLimitOrQuota = true;
          if (step.providerType === 'gemini' || step.providerType === 'gemini-backup') {
            hadGeminiRateLimit = true;
          }
          markQuarantined(step.quarantineKey, {
            isDaily: classified.kind === 'daily_quota',
            reason: classified.message,
            nowMs: now(),
          });
          // Immediately move to backup key / fallback model without hammering 429
          break;
        }

        // Transient error (500, 502, 503, timeout, empty output)
        if (attemptIdx < step.retries) {
          const delay =
            DEFAULT_RETRY_DELAYS_MS[attemptIdx] ??
            DEFAULT_RETRY_DELAYS_MS[DEFAULT_RETRY_DELAYS_MS.length - 1];
          await sleepWithAbort(sleep, delay, params.signal);
          continue;
        }
        break;
      }
    }
  }

  const finalStatus = hadAnyRateLimitOrQuota ? 429 : 503;
  const fallbackHint = !params.allowExternal
    ? ' Внешние резервные нейросети отключены в настройках палаты.'
    : '';

  throw new LlmExhaustedError(
    hadAnyRateLimitOrQuota
      ? `Все доступные бесплатные модели временно исчерпали лимит (429). Подождите 1–15 минут.${fallbackHint}`
      : `Не удалось получить ответ ни от основной, ни от резервных моделей.${fallbackHint}`,
    finalStatus,
    ownerWarnings,
  );
}

export async function generateStreamWithRouter(
  params: LlmGenerateParams,
  callbacks: LlmStreamCallbacks,
  deps: RouterDeps = {},
): Promise<LlmGenerateResult> {
  const config = deps.config || loadLlmConfig();
  const callGeminiStream = deps.callGeminiStream || callGeminiStreamProvider;
  const callOpenAiStream = deps.callOpenAiStream || callOpenAiStreamProvider;
  const sleep = deps.sleep || defaultSleep;
  const now = deps.now || Date.now;

  const candidates = buildCandidates(config, params);
  if (candidates.length === 0) {
    throw new LlmExhaustedError(
      'Ключ GEMINI_API_KEY не задан на сервере. Укажите его в переменных окружения.',
      500,
    );
  }

  const ownerWarnings: string[] = [];
  const attempted: string[] = [];
  const primaryCandidate = candidates[0];
  let hadAnyRateLimitOrQuota = false;
  let hadGeminiRateLimit = false;

  for (const step of candidates) {
    if (params.signal?.aborted) {
      return {
        text: '',
        usage: { promptTokens: 0, candidatesTokens: 0, cachedTokens: 0, totalTokens: 0 },
        meta: {
          provider: step.providerLabel,
          providerType: step.providerType,
          slot: step.slot?.slot,
          model: step.model,
          fallbackUsed: false,
          externalUsed: step.providerType === 'openai-compatible',
          warning: ownerWarnings.length > 0 ? ownerWarnings.join(' ') : undefined,
          attempted,
        },
        aborted: true,
      };
    }

    if (isForbiddenPaidModel(step.model)) {
      ownerWarnings.push(
        `Модель ${step.model} запрещена в бесплатном режиме и была пропущена.`,
      );
      continue;
    }

    if (isQuarantined(step.quarantineKey, now())) {
      continue;
    }

    let systemToSend = params.system;
    let promptToSend = params.prompt;
    let usedCompactPrompt = false;

    if (step.providerType === 'openai-compatible' && step.slot) {
      systemToSend = systemToSend
        ? sanitizeTextForExternalProvider(systemToSend)
        : undefined;
      promptToSend = sanitizeTextForExternalProvider(promptToSend);

      let estTokens = estimateInputTokens(systemToSend, promptToSend);
      if (estTokens > step.slot.maxInputTokens && params.compactPromptBuilder) {
        const compacted = params.compactPromptBuilder(step.slot.maxInputTokens);
        if (compacted) {
          systemToSend = compacted.system
            ? sanitizeTextForExternalProvider(compacted.system)
            : undefined;
          promptToSend = sanitizeTextForExternalProvider(compacted.prompt);
          estTokens = estimateInputTokens(systemToSend, promptToSend);
          usedCompactPrompt = estTokens <= step.slot.maxInputTokens;
        }
      }

      if (estTokens > step.slot.maxInputTokens) {
        ownerWarnings.push(
          `Слот ${step.providerLabel} пропущен: объём запроса (~${estTokens} токенов) превышает лимит слота (${step.slot.maxInputTokens}).`,
        );
        continue;
      }
    }

    const totalAttemptsForStep = 1 + Math.max(0, step.retries);
    for (let attemptIdx = 0; attemptIdx < totalAttemptsForStep; attemptIdx++) {
      if (params.signal?.aborted) {
        return {
          text: '',
          usage: { promptTokens: 0, candidatesTokens: 0, cachedTokens: 0, totalTokens: 0 },
          meta: {
            provider: step.providerLabel,
            providerType: step.providerType,
            slot: step.slot?.slot,
            model: step.model,
            fallbackUsed: step.providerType !== primaryCandidate.providerType ||
              step.slot?.slot !== primaryCandidate.slot?.slot ||
              normalizeModelName(step.model) !== normalizeModelName(primaryCandidate.model),
            externalUsed: step.providerType === 'openai-compatible',
            warning: ownerWarnings.length > 0 ? ownerWarnings.join(' ') : undefined,
            attempted,
          },
          aborted: true,
        };
      }
      attempted.push(`${step.providerLabel}:${step.model}`);
      let emittedAnyChunk = false;
      const isPrimaryCandidate =
        step.providerType === primaryCandidate.providerType &&
        step.slot?.slot === primaryCandidate.slot?.slot &&
        normalizeModelName(step.model) === normalizeModelName(primaryCandidate.model);

      callbacks.onStart?.({
        provider: step.providerLabel,
        providerType: step.providerType,
        model: step.model,
      });

      try {
        const onText = (full: string, delta: string) => {
          emittedAnyChunk = true;
          callbacks.onChunk(full, delta);
        };

        const releaseSlot = step.slot
          ? await acquireSlotSemaphore(`external-slot:${step.slot.slot}`, step.slot.maxConcurrentRequests ?? 2, params.signal)
          : undefined;
        let result: Awaited<ReturnType<typeof callOpenAiStream>>;
        try {
          if (params.signal?.aborted) throw new DOMException('Generation stopped.', 'AbortError');
          result = await (
            step.providerType === 'openai-compatible' && step.slot
              ? callOpenAiStream({
                  slot: step.slot,
                  system: systemToSend,
                  prompt: promptToSend,
                  maxOutputTokens: params.maxOutputTokens,
                  temperature: params.temperature,
                  responseMimeType: params.responseMimeType,
                  responseSchema: params.responseSchema,
                  signal: params.signal,
                  onText,
                })
              : callGeminiStream({
                  apiKey: step.apiKey || '',
                  model: step.model,
                  system: systemToSend,
                  prompt: promptToSend,
                  thinking: params.thinking,
                  maxOutputTokens: params.maxOutputTokens,
                  temperature: params.temperature,
                  responseMimeType: params.responseMimeType,
                  responseSchema: params.responseSchema,
                  signal: params.signal,
                  onText,
                })
          );
        } finally {
          releaseSlot?.();
        }

        return {
          text: result.text,
          usage: result.usage,
          meta: {
            provider: step.providerLabel,
            providerType: step.providerType,
            slot: step.slot?.slot,
            model: step.model,
            fallbackUsed: !isPrimaryCandidate,
            externalUsed: step.providerType === 'openai-compatible',
            warning: ownerWarnings.length > 0 ? ownerWarnings.join(' ') : undefined,
            attempted,
            hadRateLimit429: hadGeminiRateLimit,
            compacted: usedCompactPrompt,
          },
        };
      } catch (err) {
        if (err instanceof ProviderStreamAbortedError) {
          return {
            text: err.partialText,
            usage: err.usage,
            meta: {
              provider: step.providerLabel,
              providerType: step.providerType,
              slot: step.slot?.slot,
              model: step.model,
              fallbackUsed: !isPrimaryCandidate,
              externalUsed: step.providerType === 'openai-compatible',
              warning: ownerWarnings.length > 0 ? ownerWarnings.join(' ') : undefined,
              attempted,
              hadRateLimit429: hadGeminiRateLimit,
              compacted: usedCompactPrompt,
            },
            aborted: true,
          };
        }
        if (params.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
          return {
            text: '',
            usage: { promptTokens: 0, candidatesTokens: 0, cachedTokens: 0, totalTokens: 0 },
            meta: {
              provider: step.providerLabel,
              providerType: step.providerType,
              slot: step.slot?.slot,
              model: step.model,
              fallbackUsed: !isPrimaryCandidate,
              externalUsed: step.providerType === 'openai-compatible',
              warning: ownerWarnings.length > 0 ? ownerWarnings.join(' ') : undefined,
              attempted,
            },
            aborted: true,
          };
        }

        const classified = classifyProviderError(err);
        // Diagnostic: shows in Render Logs why a model was skipped (no keys or prompts are logged).
        console.warn(
          `[LLM] ${step.providerLabel}:${step.model} попытка ${attemptIdx + 1}/${totalAttemptsForStep} не удалась: ${classified.kind}${classified.status ? ` (${classified.status})` : ''} - ${String(classified.message).slice(0, 300)}`,
        );

        if (classified.kind === 'client_fatal') {
          throw new LlmClientFatalError(
            classified.status || 400,
            formatFatalClientError(classified.status, classified.message),
          );
        }

        if (classified.kind === 'billing_required') {
          ownerWarnings.push(
            `Модель ${step.model} требует платный тариф и пропущена.`,
          );
          markQuarantined(step.quarantineKey, {
            isDaily: true,
            reason: classified.message,
            nowMs: now(),
          });
          break;
        }

        if (classified.kind === 'not_found') {
          ownerWarnings.push(
            `Модель ${step.model} не найдена (404). Проверьте имя модели в Secrets.`,
          );
          break;
        }

        if (classified.kind === 'rate_limit' || classified.kind === 'daily_quota') {
          hadAnyRateLimitOrQuota = true;
          if (step.providerType === 'gemini' || step.providerType === 'gemini-backup') {
            hadGeminiRateLimit = true;
          }
          markQuarantined(step.quarantineKey, {
            isDaily: classified.kind === 'daily_quota',
            reason: classified.message,
            nowMs: now(),
          });
          break;
        }

        // Only retry or switch if nothing was streamed yet to avoid mixed outputs
        if (emittedAnyChunk) {
          throw new LlmExhaustedError(
            'Соединение прервалось во время генерации ответа. Повторите запрос или нажмите «Уточнить».',
            503,
            ownerWarnings,
          );
        }

        if (attemptIdx < step.retries) {
          const delay =
            DEFAULT_RETRY_DELAYS_MS[attemptIdx] ??
            DEFAULT_RETRY_DELAYS_MS[DEFAULT_RETRY_DELAYS_MS.length - 1];
          try {
            await sleepWithAbort(sleep, delay, params.signal);
          } catch (sleepError) {
            if (params.signal?.aborted || (sleepError instanceof Error && sleepError.name === 'AbortError')) {
              return {
                text: '',
                usage: { promptTokens: 0, candidatesTokens: 0, cachedTokens: 0, totalTokens: 0 },
                meta: {
                  provider: step.providerLabel,
                  providerType: step.providerType,
                  slot: step.slot?.slot,
                  model: step.model,
                  fallbackUsed: !isPrimaryCandidate,
                  externalUsed: step.providerType === 'openai-compatible',
                  warning: ownerWarnings.length > 0 ? ownerWarnings.join(' ') : undefined,
                  attempted,
                },
                aborted: true,
              };
            }
            throw sleepError;
          }
          continue;
        }
        break;
      }
    }
  }

  const finalStatus = hadAnyRateLimitOrQuota ? 429 : 503;
  const fallbackHint = !params.allowExternal
    ? ' Внешние резервные нейросети отключены в настройках палаты.'
    : '';

  throw new LlmExhaustedError(
    hadAnyRateLimitOrQuota
      ? `Все доступные бесплатные модели временно исчерпали лимит (429). Подождите 1–15 минут.${fallbackHint}`
      : `Не удалось получить ответ ни от основной, ни от резервных моделей.${fallbackHint}`,
    finalStatus,
    ownerWarnings,
  );
}
