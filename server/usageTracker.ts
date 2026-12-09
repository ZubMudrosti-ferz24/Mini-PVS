import { getAdminFirestore, isAdminFirestoreConfigured } from './firebaseAdmin';
import { getPacificDateKey } from './rateLimit';
import { estimateContextWindowPercent } from '../src/utils/usageFormat';
import type {
  AnalysisMode,
  UsageModelBreakdown,
  UsageSummaryResponse,
  UsageTopRequest,
} from '../src/types/legal';

export const DEFAULT_DAILY_TOKEN_BUDGET = 1_000_000;
export const DEFAULT_DAILY_REQUEST_BUDGET = 100;
export const QUOTA_HIT_TTL_MS = 15 * 60 * 1000; // 15 minutes

export interface UsageDayState {
  dateKey: string;
  spentTokens: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  spentRequests: number;
  lastRequestTokens: number;
  quotaHitAtMs: number;
  byModel: Record<string, UsageModelBreakdown>;
  topExpensiveRequests: UsageTopRequest[];
  updatedAtMs: number;
}

export function createEmptyUsageDayState(
  dateKey: string,
  nowMs: number = Date.now(),
): UsageDayState {
  return {
    dateKey,
    spentTokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    spentRequests: 0,
    lastRequestTokens: 0,
    quotaHitAtMs: 0,
    byModel: {},
    topExpensiveRequests: [],
    updatedAtMs: nowMs,
  };
}

export function getNextPacificMidnightIso(nowMs: number = Date.now()): string {
  const dateKey = getPacificDateKey(nowMs);
  const [yStr, mStr, dStr] = dateKey.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);

  // Start near UTC midnight + 8h (PST offset) for the next Pacific calendar day
  let candidateMs = Date.UTC(y, m - 1, d + 1, 8, 0, 0, 0);
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  for (let i = 0; i < 3; i++) {
    const parts = formatter.formatToParts(new Date(candidateMs));
    const map: Record<string, number> = {};
    for (const p of parts) {
      if (p.type !== 'literal') map[p.type] = Number(p.value);
    }
    const hour = map.hour === 24 ? 0 : map.hour;
    const minute = map.minute || 0;
    const ptDateStr = `${map.year}-${String(map.month).padStart(2, '0')}-${String(map.day).padStart(2, '0')}`;
    const targetNextDate = new Date(Date.UTC(y, m - 1, d + 1))
      .toISOString()
      .slice(0, 10);

    if (ptDateStr === targetNextDate && hour === 0 && minute === 0) {
      break;
    }

    if (ptDateStr < targetNextDate) {
      candidateMs += ((24 - hour) * 60 - minute) * 60 * 1000;
    } else if (ptDateStr > targetNextDate || hour > 0 || minute > 0) {
      candidateMs -= (hour * 60 + minute) * 60 * 1000;
    }
  }

  return new Date(candidateMs).toISOString();
}

export function getConfiguredBudgets(
  env: NodeJS.ProcessEnv = process.env,
): { budgetTokens: number; budgetRequests: number } {
  const parsedTokens = Number(env.DAILY_TOKEN_BUDGET);
  const budgetTokens =
    Number.isFinite(parsedTokens) && parsedTokens >= 1000
      ? Math.floor(parsedTokens)
      : DEFAULT_DAILY_TOKEN_BUDGET;

  const parsedRequests = Number(env.DAILY_REQUEST_BUDGET);
  const budgetRequests =
    Number.isFinite(parsedRequests) && parsedRequests >= 1
      ? Math.floor(parsedRequests)
      : DEFAULT_DAILY_REQUEST_BUDGET;

  return { budgetTokens, budgetRequests };
}

export function computeUsageSnapshot(params: {
  state: UsageDayState;
  budgetTokens: number;
  budgetRequests: number;
  isOwner: boolean;
  persistent: boolean;
  promptChars?: number;
  mode?: AnalysisMode;
  retrievalBudgetChars?: number;
  modelWindowTokens?: number;
  nowMs?: number;
}): UsageSummaryResponse {
  const nowMs = params.nowMs ?? Date.now();
  const tokenRatio =
    params.budgetTokens > 0 ? params.state.spentTokens / params.budgetTokens : 0;
  const reqRatio =
    params.budgetRequests > 0 ? params.state.spentRequests / params.budgetRequests : 0;

  const rawPercent = Math.max(tokenRatio, reqRatio) * 100;
  const percent = Math.min(999, Math.round(rawPercent * 10) / 10);

  const quotaHit =
    params.state.quotaHitAtMs > 0 &&
    nowMs - params.state.quotaHitAtMs >= 0 &&
    nowMs - params.state.quotaHitAtMs < QUOTA_HIT_TTL_MS;

  const ctxEstimate = estimateContextWindowPercent({
    queryChars: params.promptChars ?? 0,
    retrievalBudgetChars: params.retrievalBudgetChars,
    mode: params.mode,
    modelWindowTokens: params.modelWindowTokens,
  });

  const byModelList = Object.values(params.state.byModel).sort(
    (a, b) => b.tokens - a.tokens,
  );

  const result: UsageSummaryResponse = {
    dateKey: params.state.dateKey,
    spentTokens: params.state.spentTokens,
    budgetTokens: params.budgetTokens,
    inputTokens: params.state.inputTokens,
    outputTokens: params.state.outputTokens,
    cachedTokens: params.state.cachedTokens,
    spentRequests: params.state.spentRequests,
    budgetRequests: params.budgetRequests,
    percent,
    lastRequestTokens: params.state.lastRequestTokens,
    contextPercent: ctxEstimate.contextPercent,
    quotaHit,
    resetsAt: getNextPacificMidnightIso(nowMs),
    persistent: params.persistent,
    byModel: byModelList,
  };

  if (params.isOwner) {
    result.topExpensiveRequests = [...params.state.topExpensiveRequests].sort(
      (a, b) => b.totalTokens - a.totalTokens,
    );
  }

  return result;
}

const memoryDayStates = new Map<string, UsageDayState>();
const hydrationPromises = new Map<string, Promise<void>>();
let firestoreSyncError = false;

function coerceDayState(
  dateKey: string,
  raw: Record<string, unknown> | undefined,
): UsageDayState {
  if (!raw) return createEmptyUsageDayState(dateKey);

  const byModel: Record<string, UsageModelBreakdown> = {};
  if (raw.byModel && typeof raw.byModel === 'object') {
    for (const [k, v] of Object.entries(raw.byModel as Record<string, unknown>)) {
      if (v && typeof v === 'object') {
        const entry = v as Record<string, unknown>;
        byModel[k] = {
          model: String(entry.model || k),
          provider: String(entry.provider || ''),
          requests: Math.max(0, Number(entry.requests || 0)),
          tokens: Math.max(0, Number(entry.tokens || 0)),
          inputTokens: Math.max(0, Number(entry.inputTokens || 0)),
          outputTokens: Math.max(0, Number(entry.outputTokens || 0)),
          cachedTokens: Math.max(0, Number(entry.cachedTokens || 0)),
        };
      }
    }
  }

  const topList: UsageTopRequest[] = Array.isArray(raw.topExpensiveRequests)
    ? raw.topExpensiveRequests
        .filter((item) => item && typeof item === 'object')
        .map((item) => {
          const r = item as Record<string, unknown>;
          return {
            id: String(r.id || ''),
            timestampMs: Number(r.timestampMs || 0),
            userEmail: String(r.userEmail || ''),
            mode: String(r.mode || 'analysis'),
            model: String(r.model || ''),
            provider: String(r.provider || ''),
            totalTokens: Math.max(0, Number(r.totalTokens || 0)),
            inputTokens: Math.max(0, Number(r.inputTokens || 0)),
            outputTokens: Math.max(0, Number(r.outputTokens || 0)),
            cachedTokens: Math.max(0, Number(r.cachedTokens || 0)),
          };
        })
        .sort((a, b) => b.totalTokens - a.totalTokens)
        .slice(0, 5)
    : [];

  return {
    dateKey,
    spentTokens: Math.max(0, Number(raw.spentTokens || 0)),
    inputTokens: Math.max(0, Number(raw.inputTokens || 0)),
    outputTokens: Math.max(0, Number(raw.outputTokens || 0)),
    cachedTokens: Math.max(0, Number(raw.cachedTokens || 0)),
    spentRequests: Math.max(0, Number(raw.spentRequests || 0)),
    lastRequestTokens: Math.max(0, Number(raw.lastRequestTokens || 0)),
    quotaHitAtMs: Math.max(0, Number(raw.quotaHitAtMs || 0)),
    byModel,
    topExpensiveRequests: topList,
    updatedAtMs: Math.max(0, Number(raw.updatedAtMs || Date.now())),
  };
}

function mergeTopRequests(
  existing: UsageTopRequest[],
  incoming: UsageTopRequest,
): UsageTopRequest[] {
  const map = new Map<string, UsageTopRequest>();
  for (const r of existing) {
    map.set(r.id, r);
  }
  map.set(incoming.id, incoming);
  return Array.from(map.values())
    .sort((a, b) => b.totalTokens - a.totalTokens)
    .slice(0, 5);
}

async function ensureDayHydrated(dateKey: string): Promise<UsageDayState> {
  if (!memoryDayStates.has(dateKey)) {
    memoryDayStates.set(dateKey, createEmptyUsageDayState(dateKey));
  }

  const db = getAdminFirestore();
  if (!db) {
    return memoryDayStates.get(dateKey)!;
  }

  if (!hydrationPromises.has(dateKey)) {
    const p = (async () => {
      try {
        const snap = await db.collection('usage').doc(dateKey).get();
        if (snap.exists) {
          const remote = coerceDayState(
            dateKey,
            snap.data() as Record<string, unknown>,
          );
          const local = memoryDayStates.get(dateKey);
          if (!local || remote.spentRequests > local.spentRequests || remote.spentTokens > local.spentTokens) {
            memoryDayStates.set(dateKey, remote);
          }
        }
        firestoreSyncError = false;
      } catch (err) {
        firestoreSyncError = true;
        console.error(
          'Failed to read daily usage from Firestore:',
          err instanceof Error ? err.message : String(err),
        );
      }
    })();
    hydrationPromises.set(dateKey, p);
  }

  await hydrationPromises.get(dateKey);
  return memoryDayStates.get(dateKey)!;
}

export interface RecordUsageEventInput {
  userEmail: string;
  mode: string;
  model: string;
  provider: string;
  promptTokens: number;
  cachedTokens: number;
  candidatesTokens: number;
  totalTokens: number;
  hadRateLimit429?: boolean;
  nowMs?: number;
}

function sanitizeModelKey(provider: string, model: string): string {
  return `${provider}::${model}`.replace(/[./$[\]#]+/g, '_');
}

function applyUsageIncrementToState(
  state: UsageDayState,
  input: RecordUsageEventInput,
  requestRecord: UsageTopRequest,
  nowMs: number,
): UsageDayState {
  const inputTok = Math.max(0, Math.floor(Number(input.promptTokens) || 0));
  const outputTok = Math.max(0, Math.floor(Number(input.candidatesTokens) || 0));
  const cachedTok = Math.max(0, Math.floor(Number(input.cachedTokens) || 0));
  const totalTok = Math.max(
    inputTok + outputTok,
    Math.floor(Number(input.totalTokens) || 0),
  );

  const modelKey = sanitizeModelKey(input.provider, input.model);
  const prevModel = state.byModel[modelKey] || {
    model: input.model,
    provider: input.provider,
    requests: 0,
    tokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
  };

  return {
    dateKey: state.dateKey,
    spentTokens: state.spentTokens + totalTok,
    inputTokens: state.inputTokens + inputTok,
    outputTokens: state.outputTokens + outputTok,
    cachedTokens: state.cachedTokens + cachedTok,
    spentRequests: state.spentRequests + 1,
    lastRequestTokens: totalTok,
    quotaHitAtMs: input.hadRateLimit429
      ? Math.max(state.quotaHitAtMs, nowMs)
      : state.quotaHitAtMs,
    byModel: {
      ...state.byModel,
      [modelKey]: {
        model: input.model,
        provider: input.provider,
        requests: prevModel.requests + 1,
        tokens: prevModel.tokens + totalTok,
        inputTokens: prevModel.inputTokens + inputTok,
        outputTokens: prevModel.outputTokens + outputTok,
        cachedTokens: prevModel.cachedTokens + cachedTok,
      },
    },
    topExpensiveRequests:
      totalTok > 0
        ? mergeTopRequests(state.topExpensiveRequests, requestRecord)
        : state.topExpensiveRequests,
    updatedAtMs: nowMs,
  };
}

export async function recordUsageSuccess(
  input: RecordUsageEventInput,
): Promise<void> {
  const nowMs = input.nowMs ?? Date.now();
  const dateKey = getPacificDateKey(nowMs);
  const current = await ensureDayHydrated(dateKey);

  const inputTok = Math.max(0, Math.floor(Number(input.promptTokens) || 0));
  const outputTok = Math.max(0, Math.floor(Number(input.candidatesTokens) || 0));
  const cachedTok = Math.max(0, Math.floor(Number(input.cachedTokens) || 0));
  const totalTok = Math.max(
    inputTok + outputTok,
    Math.floor(Number(input.totalTokens) || 0),
  );

  const requestRecord: UsageTopRequest = {
    id: `req_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    timestampMs: nowMs,
    userEmail: input.userEmail.slice(0, 160),
    mode: input.mode.slice(0, 40),
    model: input.model.slice(0, 120),
    provider: input.provider.slice(0, 60),
    totalTokens: totalTok,
    inputTokens: inputTok,
    outputTokens: outputTok,
    cachedTokens: cachedTok,
  };

  const nextLocal = applyUsageIncrementToState(current, input, requestRecord, nowMs);
  memoryDayStates.set(dateKey, nextLocal);

  const db = getAdminFirestore();
  if (!db) return;

  try {
    const docRef = db.collection('usage').doc(dateKey);
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(docRef);
      const base = snap.exists
        ? coerceDayState(dateKey, snap.data() as Record<string, unknown>)
        : createEmptyUsageDayState(dateKey, nowMs);

      const merged = applyUsageIncrementToState(base, input, requestRecord, nowMs);
      tx.set(docRef, {
        ...merged,
        updatedAt: new Date(nowMs),
      });
      memoryDayStates.set(dateKey, merged);
    });
    firestoreSyncError = false;
  } catch (err) {
    firestoreSyncError = true;
    console.error(
      'Failed to persist daily usage to Firestore:',
      err instanceof Error ? err.message : String(err),
    );
  }
}

export async function recordQuotaHit429(nowMs: number = Date.now()): Promise<void> {
  const dateKey = getPacificDateKey(nowMs);
  const current = await ensureDayHydrated(dateKey);
  current.quotaHitAtMs = Math.max(current.quotaHitAtMs, nowMs);
  current.updatedAtMs = nowMs;
  memoryDayStates.set(dateKey, current);

  const db = getAdminFirestore();
  if (!db) return;

  try {
    const docRef = db.collection('usage').doc(dateKey);
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(docRef);
      const base = snap.exists
        ? coerceDayState(dateKey, snap.data() as Record<string, unknown>)
        : createEmptyUsageDayState(dateKey, nowMs);
      base.quotaHitAtMs = Math.max(base.quotaHitAtMs, nowMs);
      base.updatedAtMs = nowMs;
      tx.set(docRef, {
        ...base,
        updatedAt: new Date(nowMs),
      });
      memoryDayStates.set(dateKey, base);
    });
    firestoreSyncError = false;
  } catch (err) {
    firestoreSyncError = true;
    console.error(
      'Failed to persist quotaHit to Firestore:',
      err instanceof Error ? err.message : String(err),
    );
  }
}

export async function getDailyUsageSummary(options: {
  isOwner: boolean;
  promptChars?: number;
  mode?: AnalysisMode;
  retrievalBudgetChars?: number;
  modelWindowTokens?: number;
  nowMs?: number;
}): Promise<UsageSummaryResponse> {
  const nowMs = options.nowMs ?? Date.now();
  const dateKey = getPacificDateKey(nowMs);
  const state = await ensureDayHydrated(dateKey);
  const { budgetTokens, budgetRequests } = getConfiguredBudgets();
  const persistent = isAdminFirestoreConfigured() && !firestoreSyncError;

  return computeUsageSnapshot({
    state,
    budgetTokens,
    budgetRequests,
    isOwner: options.isOwner,
    persistent,
    promptChars: options.promptChars,
    mode: options.mode,
    retrievalBudgetChars: options.retrievalBudgetChars,
    modelWindowTokens: options.modelWindowTokens,
    nowMs,
  });
}

export function clearMemoryUsageTracker(): void {
  memoryDayStates.clear();
  hydrationPromises.clear();
  firestoreSyncError = false;
}
