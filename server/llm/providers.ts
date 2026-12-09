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

export async function callGeminiProvider(params: {
  apiKey: string;
  model: string;
  system?: string;
  prompt: string;
  thinking?: ThinkingPreference;
  maxOutputTokens?: number;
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

export class HttpStatusError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function callOpenAiCompatibleProvider(
  params: {
    slot: ExternalSlotConfig;
    system?: string;
    prompt: string;
    maxOutputTokens?: number;
    timeoutMs?: number;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<ProviderCallResult> {
  const { slot, system, prompt, maxOutputTokens, timeoutMs = 45_000 } = params;
  const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
  if (system && system.trim()) {
    messages.push({ role: 'system', content: system });
  }
  messages.push({ role: 'user', content: prompt });

  const body: Record<string, unknown> = {
    model: slot.model,
    messages,
    temperature: 0.2,
  };
  if (typeof maxOutputTokens === 'number' && maxOutputTokens > 0) {
    body.max_tokens = maxOutputTokens;
  }

  const response = await fetchImpl(`${slot.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${slot.apiKey}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });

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
      message?: {
        content?: string | Array<{ type?: string; text?: string }>;
      };
    }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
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
    throw new Error(`${slot.name}: модель вернула пустой ответ`);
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
    const res = await fetchImpl(`${slot.baseUrl}/models`, {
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
