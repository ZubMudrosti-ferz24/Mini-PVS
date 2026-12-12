import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type {
  ExternalSlotConfig,
  LlmUsage,
  SlotTestResult,
  ThinkingPreference,
} from './types';
import { normalizeModelName } from './config';

export interface ProviderCallResult {
  text: string;
  usage: LlmUsage;
}

export type ProviderErrorKind =
  | 'rate_limit'
  | 'daily_quota'
  | 'not_found'
  | 'billing_required'
  | 'transient'
  | 'client_fatal';

export interface ClassifiedProviderError {
  kind: ProviderErrorKind;
  status?: number;
  message: string;
}

export function stripThinkBlocks(text: string): string {
  if (!text) return '';
  // Remove leading <think>...</think> blocks (or unclosed leading <think>...)
  let cleaned = text.trim();
  cleaned = cleaned.replace(/^(?:<think>[\s\S]*?<\/think>\s*)+/i, '');
  cleaned = cleaned.replace(/^<think>[\s\S]*$/i, '').trim();
  return cleaned;
}

export function sanitizeTextForExternalProvider(text: string): string {
  if (!text) return '';
  return text.replace(
    /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g,
    '[email скрыт]',
  );
}

export function estimateInputTokens(system: string | undefined, prompt: string): number {
  const combinedLength = (system?.length || 0) + prompt.length;
  if (combinedLength === 0) return 0;
  // Conservative average for mixed Russian/Latin legal text (~2.4 chars per token)
  return Math.ceil(combinedLength / 2.4);
}

function extractHttpStatus(err: unknown): number | undefined {
  if (err && typeof err === 'object') {
    const obj = err as Record<string, unknown>;
    if (typeof obj.status === 'number') return obj.status;
    if (typeof obj.statusCode === 'number') return obj.statusCode;
    if (obj.response && typeof obj.response === 'object') {
      const respStatus = (obj.response as Record<string, unknown>).status;
      if (typeof respStatus === 'number') return respStatus;
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  const codeMatch = /\b(400|401|402|403|404|408|429|500|502|503|504)\b/.exec(msg);
  return codeMatch ? Number(codeMatch[1]) : undefined;
}

export function classifyProviderError(
  err: unknown,
  explicitStatus?: number,
): ClassifiedProviderError {
  const message = err instanceof Error ? err.message : String(err || 'Неизвестная ошибка');
  const lower = message.toLowerCase();
  const status = explicitStatus ?? extractHttpStatus(err);

  if (
    lower.includes('billing') ||
    lower.includes('paid tier') ||
    lower.includes('paid plan') ||
    lower.includes('enable billing') ||
    lower.includes('requires a paid') ||
    lower.includes('нужен платный тариф') ||
    lower.includes('free_tier_requests') && lower.includes('limit: 0') ||
    status === 402
  ) {
    return { kind: 'billing_required', status, message };
  }

  if (
    status === 404 ||
    lower.includes('not_found') ||
    lower.includes('is not found for api version') ||
    lower.includes('model_not_found') ||
    lower.includes('does not exist')
  ) {
    return { kind: 'not_found', status: 404, message };
  }

  if (
    status === 429 ||
    lower.includes('resource_exhausted') ||
    lower.includes('too many requests') ||
    lower.includes('rate limit')
  ) {
    const isDaily =
      lower.includes('per day') ||
      lower.includes('daily') ||
      lower.includes('rpd') ||
      lower.includes('day') && lower.includes('quota') ||
      lower.includes('exceeded your current quota');
    return {
      kind: isDaily ? 'daily_quota' : 'rate_limit',
      status: 429,
      message,
    };
  }

  if (status === 400 || status === 401 || status === 403) {
    return { kind: 'client_fatal', status, message };
  }

  if (
    status === 408 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('aborterror') ||
    lower.includes('aborted') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout') ||
    lower.includes('fetch failed') ||
    lower.includes('network') ||
    lower.includes('unavailable') ||
    lower.includes('overloaded')
  ) {
    return { kind: 'transient', status, message };
  }

  return { kind: 'transient', status, message };
}

function mapThinkingLevel(
  model: string,
  thinking?: ThinkingPreference,
): ThinkingLevel | undefined {
  if (!thinking) return undefined;
  const normalized = normalizeModelName(model);
  // Thinking level is valid for Gemini 3 and Gemini 4 text models
  if (!normalized.includes('gemini-3') && !normalized.includes('gemini-4')) {
    return undefined;
  }
  if (thinking === 'HIGH') return ThinkingLevel.HIGH;
  if (thinking === 'LOW') return ThinkingLevel.LOW;
  return ThinkingLevel.MEDIUM;
}

export function supportsExplicitTemperature(model: string): boolean {
  const normalized = normalizeModelName(model);
  // Gemini 4 models recommend default sampling without temperature parameter
  return !normalized.startsWith('gemini-4');
}

export async function callGeminiProvider(params: {
  apiKey: string;
  model: string;
  system?: string;
  prompt: string;
  thinking?: ThinkingPreference;
  maxOutputTokens?: number;
  temperature?: number;
  responseMimeType?: string;
  responseSchema?: unknown;
  signal?: AbortSignal;
}): Promise<ProviderCallResult> {
  const ai = new GoogleGenAI({
    apiKey: params.apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const mappedThinking = mapThinkingLevel(params.model, params.thinking);
  const config: NonNullable<
    Parameters<GoogleGenAI['models']['generateContent']>[0]['config']
  > = {};
  if (params.system) {
    config.systemInstruction = params.system;
  }
  if (mappedThinking) {
    config.thinkingConfig = { thinkingLevel: mappedThinking };
  }
  if (typeof params.maxOutputTokens === 'number' && params.maxOutputTokens > 0) {
    config.maxOutputTokens = params.maxOutputTokens;
  }
  if (
    typeof params.temperature === 'number' &&
    Number.isFinite(params.temperature) &&
    supportsExplicitTemperature(params.model)
  ) {
    config.temperature = params.temperature;
  }
  if (params.responseMimeType) {
    config.responseMimeType = params.responseMimeType;
  }
  if (params.responseSchema) {
    config.responseSchema = params.responseSchema as NonNullable<typeof config.responseSchema>;
  }
  if (params.signal) {
    config.abortSignal = params.signal;
  }

  const response = await ai.models.generateContent({
    model: params.model,
    contents: params.prompt,
    config,
  });

  const text = (response.text || '').trim();
  if (!text) {
    throw new Error('EMPTY_MODEL_RESPONSE');
  }

  const meta = response.usageMetadata;
  const promptTokens = Number(meta?.promptTokenCount || 0);
  const candidatesTokens = Number(meta?.candidatesTokenCount || 0);
  const cachedTokens = Number(meta?.cachedContentTokenCount || 0);
  const totalTokens = Number(
    meta?.totalTokenCount || promptTokens + candidatesTokens,
  );

  return {
    text,
    usage: {
      promptTokens,
      candidatesTokens,
      cachedTokens,
      totalTokens,
    },
  };
}

export class ProviderStreamAbortedError extends Error {
  partialText: string;
  usage: LlmUsage;
  constructor(partialText: string, usage: LlmUsage) {
    super('STREAM_ABORTED');
    this.partialText = partialText;
    this.usage = usage;
  }
}

export async function callGeminiStreamProvider(params: {
  apiKey: string;
  model: string;
  system?: string;
  prompt: string;
  thinking?: ThinkingPreference;
  maxOutputTokens?: number;
  temperature?: number;
  responseMimeType?: string;
  responseSchema?: unknown;
  signal?: AbortSignal;
  onText?: (fullText: string, delta: string) => void;
}): Promise<ProviderCallResult & { aborted?: boolean }> {
  const ai = new GoogleGenAI({
    apiKey: params.apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const mappedThinking = mapThinkingLevel(params.model, params.thinking);
  const config: NonNullable<
    Parameters<GoogleGenAI['models']['generateContentStream']>[0]['config']
  > = {};
  if (params.system) {
    config.systemInstruction = params.system;
  }
  if (mappedThinking) {
    config.thinkingConfig = { thinkingLevel: mappedThinking };
  }
  if (typeof params.maxOutputTokens === 'number' && params.maxOutputTokens > 0) {
    config.maxOutputTokens = params.maxOutputTokens;
  }
  if (
    typeof params.temperature === 'number' &&
    Number.isFinite(params.temperature) &&
    supportsExplicitTemperature(params.model)
  ) {
    config.temperature = params.temperature;
  }
  if (params.responseMimeType) {
    config.responseMimeType = params.responseMimeType;
  }
  if (params.responseSchema) {
    config.responseSchema = params.responseSchema as NonNullable<typeof config.responseSchema>;
  }
  if (params.signal) {
    config.abortSignal = params.signal;
  }

  const stream = await ai.models.generateContentStream({
    model: params.model,
    contents: params.prompt,
    config,
  });

  let accumulated = '';
  let promptTokens = 0;
  let candidatesTokens = 0;
  let cachedTokens = 0;
  let totalTokens = 0;
  let aborted = false;

  try {
    for await (const chunk of stream) {
      if (params.signal?.aborted) {
        aborted = true;
        break;
      }
      const delta = typeof chunk.text === 'string' ? chunk.text : '';
      if (delta) {
        accumulated += delta;
        params.onText?.(accumulated, delta);
      }
      if (chunk.usageMetadata) {
        promptTokens = Number(chunk.usageMetadata.promptTokenCount || promptTokens);
        candidatesTokens = Number(chunk.usageMetadata.candidatesTokenCount || candidatesTokens);
        cachedTokens = Number(chunk.usageMetadata.cachedContentTokenCount || cachedTokens);
        totalTokens = Number(
          chunk.usageMetadata.totalTokenCount || promptTokens + candidatesTokens,
        );
      }
    }
  } catch (err) {
    if (params.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      aborted = true;
    } else {
      throw err;
    }
  }

  const usage: LlmUsage = {
    promptTokens,
    candidatesTokens,
    cachedTokens,
    totalTokens: totalTokens || promptTokens + candidatesTokens,
  };

  if (aborted) {
    throw new ProviderStreamAbortedError(accumulated, usage);
  }

  const text = accumulated.trim();
  if (!text) {
    throw new Error('EMPTY_MODEL_RESPONSE');
  }

  return { text, usage };
}

export class HttpStatusError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function isNvidiaIntegrateSlot(slot: ExternalSlotConfig): boolean {
  try {
    return new URL(slot.baseUrl).hostname.toLowerCase() === 'integrate.api.nvidia.com';
  } catch {
    return false;
  }
}

function isNvidiaNemotronSlot(slot: ExternalSlotConfig): boolean {
  return isNvidiaIntegrateSlot(slot) &&
    slot.model.toLowerCase().startsWith('nvidia/nemotron-3.5-super-vl');
}

async function resolveNvidiaPendingResponse(
  response: Response,
  slot: ExternalSlotConfig,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
): Promise<Response> {
  if (response.status !== 202) return response;
  if (!isNvidiaIntegrateSlot(slot)) {
    throw new Error(`${slot.name}: провайдер вернул HTTP 202 (запрос принят, ответ ещё не готов)`);
  }

  let requestId = response.headers.get('nvcf-reqid') || response.headers.get('x-nvcf-reqid') || '';
  if (!requestId) {
    try {
      const pendingBody = await response.json() as { requestId?: string; request_id?: string };
      requestId = pendingBody.requestId || pendingBody.request_id || '';
    } catch {
      // The documented request ID is normally returned in the nvcf-reqid response header.
    }
  } else {
    await response.body?.cancel().catch(() => undefined);
  }

  if (!requestId || !/^[a-zA-Z0-9-]{8,64}$/.test(requestId)) {
    throw new Error(`${slot.name}: NVIDIA приняла запрос (202), но не вернула корректный nvcf-reqid`);
  }

  const base = new URL(slot.baseUrl);
  const location = response.headers.get('location');
  const pollUrl = location
    ? new URL(location, `${base.origin}${base.pathname.replace(/\/$/, '')}/`)
    : new URL(`status/${encodeURIComponent(requestId)}`, `${base.origin}${base.pathname.replace(/\/$/, '')}/`);
  if (pollUrl.origin !== base.origin) {
    throw new Error(`${slot.name}: NVIDIA вернула адрес опроса статуса на другом домене; запрос не перенаправлен`);
  }

  for (let attempt = 0; attempt < 60; attempt++) {
    if (signal.aborted) throw signal.reason || new Error('NVIDIA status polling aborted');
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, 1500);
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal.reason || new Error('NVIDIA status polling aborted'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });

    const polled = await fetchImpl(pollUrl.toString(), {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${slot.apiKey}`,
      },
      signal,
    });
    if (polled.status === 202) {
      await polled.body?.cancel().catch(() => undefined);
      continue;
    }
    if (polled.status === 404) {
      await polled.body?.cancel().catch(() => undefined);
      throw new Error(`${slot.name}: NVIDIA status endpoint не распознал принятый запрос; результат не удалось получить`);
    }
    return polled;
  }

  throw new Error(`${slot.name}: NVIDIA не завершила принятый запрос до истечения лимита ожидания (request ${requestId})`);
}

export async function callOpenAiCompatibleProvider(
  params: {
    slot: ExternalSlotConfig;
    system?: string;
    prompt: string;
    maxOutputTokens?: number;
    temperature?: number;
    timeoutMs?: number;
    responseMimeType?: string;
    responseSchema?: unknown;
    signal?: AbortSignal;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<ProviderCallResult> {
  const {
    slot,
    system,
    prompt,
    maxOutputTokens,
    temperature = 0.2,
    timeoutMs = isNvidiaNemotronSlot(slot) ? 120_000 : 90_000,
    responseMimeType,
    responseSchema,
    signal,
  } = params;
  const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
  if (system && system.trim()) {
    messages.push({ role: 'system', content: system });
  }
  messages.push({ role: 'user', content: prompt });

  const body: Record<string, unknown> = {
    model: slot.model,
    messages,
    temperature,
    ...(isNvidiaNemotronSlot(slot)
      ? { reasoning_effort: 'none' }
      : {}),
  };
  if (typeof maxOutputTokens === 'number' && maxOutputTokens > 0) {
    body.max_tokens = maxOutputTokens;
  }
  const wantsJson = responseMimeType?.toLowerCase() === 'application/json';
  if (wantsJson) {
    body.response_format = { type: 'json_object' };
    const schemaText = responseSchema ? `\nRequested response schema: ${JSON.stringify(responseSchema)}` : '';
    const jsonInstruction = `Return only valid JSON. The response format is JSON; do not use Markdown fences or prose outside the JSON value.${schemaText}`;
    const systemMessage = messages.find((message) => message.role === 'system');
    if (systemMessage) systemMessage.content = `${systemMessage.content}\n\n${jsonInstruction}`;
    else messages.unshift({ role: 'system', content: jsonInstruction });
  }

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = signal
    ? AbortSignal.any([signal, timeoutSignal])
    : timeoutSignal;
  const request = (requestBody: Record<string, unknown>) => fetchImpl(`${slot.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${slot.apiKey}`,
    },
    body: JSON.stringify(requestBody),
    signal: combinedSignal,
  });
  let response = await request(body);
  // Some OpenAI-compatible APIs reject response_format. Retry once without it only
  // when the provider explicitly identifies this parameter as unsupported.
  if (wantsJson && (response.status === 400 || response.status === 422)) {
    const errorText = await response.clone().text().catch(() => '');
    const mentionsFormat = /response_format|json_object|must contain.{0,40}json/i.test(errorText);
    const rejectsFormat = /unsupported|not support|unknown|unrecognized|extra field|invalid parameter|not enabled|not allowed|invalid_request|must contain.{0,40}json/i.test(errorText);
    if (mentionsFormat && rejectsFormat) {
      await response.body?.cancel().catch(() => undefined);
      const fallbackBody = { ...body };
      delete fallbackBody.response_format;
      response = await request(fallbackBody);
    }
  }
  response = await resolveNvidiaPendingResponse(response, slot, combinedSignal, fetchImpl);

  if (!response.ok) {
    let errDetail = `HTTP ${response.status}`;
    try {
      const textBody = await response.text();
      if (textBody) {
        try {
          const parsed = JSON.parse(textBody) as { error?: { message?: string } | string; message?: string };
          if (typeof parsed.error === 'string') {
            errDetail = parsed.error;
          } else if (parsed.error?.message) {
            errDetail = parsed.error.message;
          } else if (parsed.message) {
            errDetail = parsed.message;
          } else {
            errDetail = textBody.slice(0, 300);
          }
        } catch {
          errDetail = textBody.slice(0, 300);
        }
      }
    } catch {
      // ignore body read error
    }
    throw new HttpStatusError(response.status, `${slot.name}: ${errDetail}`);
  }

  const payload = (await response.json()) as {
    choices?: Array<{
      finish_reason?: string | null;
      message?: {
        content?: string | Array<{ type?: string; text?: string }>;
      };
    }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
      completion_tokens_details?: { reasoning_tokens?: number };
    };
  };

  const rawContent = payload.choices?.[0]?.message?.content;
  let contentStr = '';
  if (typeof rawContent === 'string') {
    contentStr = rawContent;
  } else if (Array.isArray(rawContent)) {
    contentStr = rawContent
      .map((part) => (typeof part?.text === 'string' ? part.text : ''))
      .join('\n');
  }

  const text = stripThinkBlocks(contentStr);
  if (!text) {
    const finishReason = payload.choices?.[0]?.finish_reason || 'unknown';
    const completionTokens = Number(payload.usage?.completion_tokens || 0);
    const reasoningTokens = Number(payload.usage?.completion_tokens_details?.reasoning_tokens || 0);
    throw new Error(
      `${slot.name}: пустой финальный ответ (finish_reason=${finishReason}, output_tokens=${completionTokens}, reasoning_tokens=${reasoningTokens})`,
    );
  }

  const promptTokens = Number(payload.usage?.prompt_tokens || 0);
  const candidatesTokens = Number(payload.usage?.completion_tokens || 0);
  const totalTokens = Number(
    payload.usage?.total_tokens || promptTokens + candidatesTokens,
  );

  return {
    text,
    usage: {
      promptTokens,
      candidatesTokens,
      cachedTokens: 0,
      totalTokens,
    },
  };
}

export async function callOpenAiStreamProvider(
  params: {
    slot: ExternalSlotConfig;
    system?: string;
    prompt: string;
    maxOutputTokens?: number;
    temperature?: number;
    timeoutMs?: number;
    responseMimeType?: string;
    responseSchema?: unknown;
    signal?: AbortSignal;
    onText?: (fullText: string, delta: string) => void;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<ProviderCallResult> {
  const {
    slot,
    system,
    prompt,
    maxOutputTokens,
    temperature = 0.2,
    timeoutMs,
    responseMimeType,
    responseSchema,
    signal,
    onText,
  } = params;
  // Cloudflare Workers AI can take longer to produce its first token on large legal prompts.
  // Keep a bounded provider timeout while preserving the caller's AbortSignal for user Stop.
  const effectiveTimeoutMs =
    timeoutMs ?? (isNvidiaNemotronSlot(slot) ? 120_000 : slot.baseUrl.toLowerCase().includes('cloudflare') ? 150_000 : 55_000);
  const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
  if (system && system.trim()) {
    messages.push({ role: 'system', content: system });
  }
  messages.push({ role: 'user', content: prompt });

  const body: Record<string, unknown> = {
    model: slot.model,
    messages,
    temperature,
    stream: true,
    ...(isNvidiaNemotronSlot(slot)
      ? { reasoning_effort: 'none', stream_options: { include_usage: true } }
      : {}),
  };
  if (typeof maxOutputTokens === 'number' && maxOutputTokens > 0) {
    body.max_tokens = maxOutputTokens;
  }
  const wantsJson = responseMimeType?.toLowerCase() === 'application/json';
  if (wantsJson) {
    body.response_format = { type: 'json_object' };
    const schemaText = responseSchema ? `\nRequested response schema: ${JSON.stringify(responseSchema)}` : '';
    const jsonInstruction = `Return only valid JSON. The response format is JSON; do not use Markdown fences or prose outside the JSON value.${schemaText}`;
    const systemMessage = messages.find((message) => message.role === 'system');
    if (systemMessage) systemMessage.content = `${systemMessage.content}\n\n${jsonInstruction}`;
    else messages.unshift({ role: 'system', content: jsonInstruction });
  }

  const timeoutSignal = AbortSignal.timeout(effectiveTimeoutMs);
  const combinedSignal = signal
    ? AbortSignal.any([signal, timeoutSignal])
    : timeoutSignal;
  const request = (requestBody: Record<string, unknown>) => fetchImpl(`${slot.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${slot.apiKey}`,
    },
    body: JSON.stringify(requestBody),
    signal: combinedSignal,
  });
  let response = await request(body);
  if (wantsJson && (response.status === 400 || response.status === 422)) {
    const errorText = await response.clone().text().catch(() => '');
    const mentionsFormat = /response_format|json_object|must contain.{0,40}json/i.test(errorText);
    const rejectsFormat = /unsupported|not support|unknown|unrecognized|extra field|invalid parameter|not enabled|not allowed|invalid_request|must contain.{0,40}json/i.test(errorText);
    if (mentionsFormat && rejectsFormat) {
      await response.body?.cancel().catch(() => undefined);
      const fallbackBody = { ...body };
      delete fallbackBody.response_format;
      response = await request(fallbackBody);
    }
  }
  response = await resolveNvidiaPendingResponse(response, slot, combinedSignal, fetchImpl);

  if (!response.ok) {
    let errDetail = `HTTP ${response.status}`;
    try {
      const textBody = await response.text();
      if (textBody) errDetail = textBody.slice(0, 300);
    } catch {
      // ignore
    }
    throw new HttpStatusError(response.status, `${slot.name}: ${errDetail}`);
  }

  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('text/event-stream') || !response.body) {
    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };
    const rawContent = payload.choices?.[0]?.message?.content || '';
    const text = stripThinkBlocks(rawContent);
    if (!text) throw new Error(`${slot.name}: модель вернула пустой ответ`);
    onText?.(text, text);
    const promptTokens = Number(payload.usage?.prompt_tokens || 0);
    const candidatesTokens = Number(payload.usage?.completion_tokens || 0);
    return {
      text,
      usage: {
        promptTokens,
        candidatesTokens,
        cachedTokens: 0,
        totalTokens: Number(payload.usage?.total_tokens || promptTokens + candidatesTokens),
      },
    };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let rawAccumulated = '';
  let emittedLength = 0;
  let promptTokens = 0;
  let candidatesTokens = 0;
  let totalTokens = 0;
  let finishReason = '';
  let reasoningTokens = 0;

  try {
    while (true) {
      if (signal?.aborted) {
        throw new ProviderStreamAbortedError(stripThinkBlocks(rawAccumulated), {
          promptTokens,
          candidatesTokens,
          cachedTokens: 0,
          totalTokens: totalTokens || promptTokens + candidatesTokens,
        });
      }
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const dataPart = line.slice(5).trim();
        if (!dataPart || dataPart === '[DONE]') continue;
        try {
          const parsed = JSON.parse(dataPart) as {
            choices?: Array<{
              delta?: { content?: string };
              message?: { content?: string };
              finish_reason?: string | null;
            }>;
            usage?: {
              prompt_tokens?: number;
              completion_tokens?: number;
              total_tokens?: number;
              completion_tokens_details?: { reasoning_tokens?: number };
            };
          };
          const piece =
            parsed.choices?.[0]?.delta?.content ??
            parsed.choices?.[0]?.message?.content ??
            '';
          if (piece) {
            rawAccumulated += piece;
            const trimmedStart = rawAccumulated.trimStart();
            // Do not emit partial <think> reasoning block until it completes
            const insideLeadingThink =
              trimmedStart.toLowerCase().startsWith('<think>') &&
              !trimmedStart.toLowerCase().includes('</think>');
            if (!insideLeadingThink) {
              const cleanSoFar = stripThinkBlocks(rawAccumulated);
              if (cleanSoFar.length > emittedLength) {
                const delta = cleanSoFar.slice(emittedLength);
                emittedLength = cleanSoFar.length;
                onText?.(cleanSoFar, delta);
              }
            }
          }
          if (parsed.choices?.[0]?.finish_reason) {
            finishReason = parsed.choices[0].finish_reason || '';
          }
          if (parsed.usage) {
            promptTokens = Number(parsed.usage.prompt_tokens || promptTokens);
            candidatesTokens = Number(parsed.usage.completion_tokens || candidatesTokens);
            reasoningTokens = Number(parsed.usage.completion_tokens_details?.reasoning_tokens || reasoningTokens);
            totalTokens = Number(
              parsed.usage.total_tokens || promptTokens + candidatesTokens,
            );
          }
        } catch {
          // Skip malformed SSE delta frame
        }
      }
    }
  } catch (err) {
    if (err instanceof ProviderStreamAbortedError) throw err;
    if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw new ProviderStreamAbortedError(stripThinkBlocks(rawAccumulated), {
        promptTokens,
        candidatesTokens,
        cachedTokens: 0,
        totalTokens: totalTokens || promptTokens + candidatesTokens,
      });
    }
    throw err;
  }

  const finalText = stripThinkBlocks(rawAccumulated);
  if (!finalText) {
    throw new Error(
      `${slot.name}: пустой потоковый ответ (finish_reason=${finishReason || 'unknown'}, output_tokens=${candidatesTokens}, reasoning_tokens=${reasoningTokens})`,
    );
  }

  return {
    text: finalText,
    usage: {
      promptTokens,
      candidatesTokens,
      cachedTokens: 0,
      totalTokens: totalTokens || promptTokens + candidatesTokens,
    },
  };
}

export async function testExternalSlotConnection(
  slot: ExternalSlotConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<SlotTestResult> {
  if (!slot.configured) {
    return {
      slot: slot.slot,
      name: slot.name,
      model: slot.model,
      configured: false,
      ok: false,
      message: 'Слот не настроен (укажите BASE_URL, API_KEY и MODEL в переменных окружения).',
    };
  }

  try {
    // Cloudflare Workers AI's OpenAI-compatible endpoint does not support GET /models.
    // Send a minimal chat completion instead to verify both authentication and model access.
    const isCloudflare = new URL(slot.baseUrl).hostname.toLowerCase() === "api.cloudflare.com";
    const res = isCloudflare
      ? await fetchImpl(`${slot.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${slot.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: slot.model,
            messages: [{ role: 'user', content: 'Reply with OK.' }],
            max_tokens: 5,
            stream: false,
          }),
          signal: AbortSignal.timeout(12_000),
        })
      : await fetchImpl(`${slot.baseUrl}/models`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${slot.apiKey}`,
          },
          signal: AbortSignal.timeout(12_000),
        });

    if (!res.ok) {
      let reason = `HTTP ${res.status}`;
      try {
        const bodyText = await res.text();
        if (bodyText) {
          reason = `${reason}: ${bodyText.slice(0, 200)}`;
        }
      } catch {
        // ignore
      }
      return {
        slot: slot.slot,
        name: slot.name,
        model: slot.model,
        configured: true,
        ok: false,
        message: `Ошибка подключения (${reason})`,
      };
    }

    const data = (await res.json()) as {
      data?: Array<{ id?: string }>;
      models?: Array<{ id?: string; name?: string }>;
    };

    const modelIds: string[] = [];
    if (Array.isArray(data.data)) {
      for (const item of data.data) {
        if (typeof item?.id === 'string') modelIds.push(item.id);
      }
    } else if (Array.isArray(data.models)) {
      for (const item of data.models) {
        if (typeof item?.id === 'string') modelIds.push(item.id);
        else if (typeof item?.name === 'string') modelIds.push(item.name);
      }
    }

    const modelFound =
      modelIds.length === 0 ||
      modelIds.some((id) => id.toLowerCase() === slot.model.toLowerCase());

    if (!modelFound) {
      return {
        slot: slot.slot,
        name: slot.name,
        model: slot.model,
        configured: true,
        ok: false,
        modelFound: false,
        availableModelsCount: modelIds.length,
        suggestedModels: modelIds.slice(0, 6),
        message: `Сервис отвечает, но модель "${slot.model}" не найдена в списке (доступны: ${modelIds
          .slice(0, 5)
          .join(', ')}).`,
      };
    }

    return {
      slot: slot.slot,
      name: slot.name,
      model: slot.model,
      configured: true,
      ok: true,
      modelFound: true,
      availableModelsCount: modelIds.length,
      suggestedModels: modelIds.slice(0, 6),
      message:
        modelIds.length > 0
          ? `работает (доступно моделей: ${modelIds.length})`
          : 'работает',
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return {
      slot: slot.slot,
      name: slot.name,
      model: slot.model,
      configured: true,
      ok: false,
      message: `Ошибка сети: ${reason}`,
    };
  }
}
