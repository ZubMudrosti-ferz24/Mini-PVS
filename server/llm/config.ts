import type {
  ExternalRole,
  ExternalSlotConfig,
  LlmConfig,
  LlmPublicOverview,
  SlotPublicInfo,
} from './types';

export const DEFAULT_MODEL_MAIN = 'gemini-3.5-flash-lite';
export const DEFAULT_MODEL_FALLBACK = 'gemini-3.8-flash';
export const DEFAULT_MODEL_CHECK = 'gemini-3.8-flash';
export const DEFAULT_PRIORITY_MAIN = ['nvidia', 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'cloudflare'];
export const DEFAULT_PRIORITY_FALLBACK = ['nvidia', 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'cloudflare'];
export const DEFAULT_PRIORITY_CHECK = ['gemini-3.8-flash', 'cloudflare', 'nvidia', 'gemini-3.5-flash-lite'];

function parsePriority(raw: string | undefined, fallback: string[]): string[] {
  const values = (raw || '').split(',').map((item) => item.trim().toLowerCase()).filter(Boolean);
  return values.length ? Array.from(new Set(values)) : [...fallback];
}
export const DEFAULT_EXT_MAX_INPUT_TOKENS = 30_000;

export const FORBIDDEN_PAID_GEMINI_MODELS = new Set<string>([
  'gemini-4-carbon',
  'gemini-4-argon',
  'gemini-4-neon',
  'gemini-3-pro-image',
  'gemini-nano-banana-3',
  'gemini-3.1-flash-lite-image',
  'gemini-omni-1.2-flash',
  'genie-4',
  'lyria-3-clip-preview',
  'lyria-3-pro-preview',
]);

export function normalizeModelName(model: string): string {
  return model.trim().replace(/^models\//i, '').toLowerCase();
}

export function isForbiddenPaidModel(model: string): boolean {
  const normalized = normalizeModelName(model);
  if (!normalized) return false;
  if (FORBIDDEN_PAID_GEMINI_MODELS.has(normalized)) return true;
  return (
    normalized.startsWith('gemini-4-carbon') ||
    normalized.startsWith('gemini-4-argon') ||
    normalized.startsWith('gemini-4-neon') ||
    normalized.includes('pro-image') ||
    normalized.includes('nano-banana') ||
    normalized.includes('lyria-') ||
    normalized.startsWith('genie-')
  );
}

function parseRole(raw: string | undefined): ExternalRole {
  const value = (raw || '').trim().toLowerCase();
  if (value === 'writer' || value === 'checker' || value === 'both') {
    return value;
  }
  return 'both';
}

function parseMaxConcurrentRequests(raw: string | undefined): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1) return 2;
  return Math.min(20, Math.floor(parsed));
}

function parseMaxInputTokens(raw: string | undefined): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1000) {
    return DEFAULT_EXT_MAX_INPUT_TOKENS;
  }
  return Math.floor(parsed);
}

function readExternalSlot(
  env: NodeJS.ProcessEnv,
  slot: 1 | 2 | 3,
): ExternalSlotConfig {
  const prefix = `EXT${slot}_`;
  const defaultName =
    slot === 1 ? 'Mistral' : slot === 2 ? 'Cerebras' : 'Groq';
  const name = (env[`${prefix}NAME`] || defaultName).trim();
  const baseUrl = (env[`${prefix}BASE_URL`] || '').trim().replace(/\/+$/, '');
  const apiKey = (env[`${prefix}API_KEY`] || '').trim();
  const model = (env[`${prefix}MODEL`] || '').trim();
  const role = parseRole(env[`${prefix}ROLE`]);
  const maxInputTokens = parseMaxInputTokens(env[`${prefix}MAX_INPUT_TOKENS`]);
  const maxConcurrentRequests = parseMaxConcurrentRequests(env[`${prefix}MAX_CONCURRENT_REQUESTS`]);
  const configured = Boolean(baseUrl && apiKey && model);

  return {
    slot,
    name,
    baseUrl,
    apiKey,
    model,
    role,
    maxInputTokens,
    maxConcurrentRequests,
    configured,
  };
}

export function loadLlmConfig(env: NodeJS.ProcessEnv = process.env): LlmConfig {
  return {
    geminiApiKey: (env.GEMINI_API_KEY || '').trim(),
    geminiApiKeyBackup: (env.GEMINI_API_KEY_BACKUP || '').trim(),
    modelMain: (env.MODEL_MAIN || DEFAULT_MODEL_MAIN).trim() || DEFAULT_MODEL_MAIN,
    modelFallback: (env.MODEL_FALLBACK || DEFAULT_MODEL_FALLBACK).trim() || DEFAULT_MODEL_FALLBACK,
    modelCheck: (env.MODEL_CHECK || DEFAULT_MODEL_CHECK).trim() || DEFAULT_MODEL_CHECK,
    externalSlots: [
      readExternalSlot(env, 1),
      readExternalSlot(env, 2),
      readExternalSlot(env, 3),
    ],
    priorityMain: parsePriority(env.LLM_PRIORITY_MAIN, DEFAULT_PRIORITY_MAIN),
    priorityFallback: parsePriority(env.LLM_PRIORITY_FALLBACK, DEFAULT_PRIORITY_FALLBACK),
    priorityCheck: parsePriority(env.LLM_PRIORITY_CHECK, DEFAULT_PRIORITY_CHECK),
  };
}

function extractBaseHost(baseUrl: string): string | undefined {
  if (!baseUrl) return undefined;
  try {
    return new URL(baseUrl).host;
  } catch {
    return undefined;
  }
}

export function getPublicLlmOverview(config: LlmConfig = loadLlmConfig()): LlmPublicOverview {
  const slots: SlotPublicInfo[] = config.externalSlots.map((slot) => ({
    slot: slot.slot,
    name: slot.name,
    model: slot.model,
    role: slot.role,
    maxInputTokens: slot.maxInputTokens,
    configured: slot.configured,
    baseHost: extractBaseHost(slot.baseUrl),
  }));

  return {
    modelMain: config.modelMain,
    modelFallback: config.modelFallback,
    modelCheck: config.modelCheck,
    hasPrimaryKey: Boolean(config.geminiApiKey),
    hasBackupKey: Boolean(config.geminiApiKeyBackup),
    slots,
  };
}
