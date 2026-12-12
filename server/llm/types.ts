export type LlmTier = 'main' | 'fallback' | 'check';

export type ThinkingPreference = 'LOW' | 'MEDIUM' | 'HIGH';

export type ExternalRole = 'writer' | 'checker' | 'both';

export type ProviderType = 'gemini' | 'gemini-backup' | 'openai-compatible';

export interface ExternalSlotConfig {
  slot: 1 | 2 | 3;
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  role: ExternalRole;
  maxInputTokens: number;
  /** Maximum simultaneous requests routed through this slot (process-local). */
  maxConcurrentRequests?: number;
  configured: boolean;
}

export interface LlmConfig {
  geminiApiKey: string;
  geminiApiKeyBackup: string;
  modelMain: string;
  modelFallback: string;
  modelCheck: string;
  externalSlots: ExternalSlotConfig[];
  priorityMain?: string[];
  priorityFallback?: string[];
  priorityCheck?: string[];
}

export interface LlmUsage {
  promptTokens: number;
  candidatesTokens: number;
  cachedTokens: number;
  totalTokens: number;
}

export interface LlmResponseMeta {
  provider: string;
  providerType: ProviderType;
  slot?: 1 | 2 | 3;
  model: string;
  fallbackUsed: boolean;
  externalUsed: boolean;
  warning?: string;
  attempted: string[];
  hadRateLimit429?: boolean;
  /** True only when this successful provider call used compactPromptBuilder output. */
  compacted?: boolean;
}

export interface LlmPromptPayload {
  system?: string;
  prompt: string;
}

export interface LlmGenerateParams {
  system?: string;
  prompt: string;
  thinking?: ThinkingPreference;
  maxOutputTokens?: number;
  temperature?: number;
  responseMimeType?: string;
  responseSchema?: unknown;
  tier: LlmTier;
  allowExternal?: boolean;
  preferDifferentFromProvider?: string;
  compactPromptBuilder?: (maxInputTokens: number) => LlmPromptPayload | null;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface LlmGenerateResult {
  text: string;
  usage: LlmUsage;
  meta: LlmResponseMeta;
  aborted?: boolean;
}

export interface LlmStreamCallbacks {
  onChunk: (fullText: string, delta: string) => void;
  onStart?: (info: { provider: string; providerType: ProviderType; model: string }) => void;
}

export interface SlotPublicInfo {
  slot: 1 | 2 | 3;
  name: string;
  model: string;
  role: ExternalRole;
  maxInputTokens: number;
  configured: boolean;
  baseHost?: string;
}

export interface LlmPublicOverview {
  modelMain: string;
  modelFallback: string;
  modelCheck: string;
  hasPrimaryKey: boolean;
  hasBackupKey: boolean;
  slots: SlotPublicInfo[];
}

export interface SlotTestResult {
  slot: 1 | 2 | 3;
  name: string;
  model: string;
  configured: boolean;
  ok: boolean;
  message: string;
  modelFound?: boolean;
  availableModelsCount?: number;
  suggestedModels?: string[];
}
