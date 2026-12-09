export const DEFAULT_DAILY_LIMIT_PER_USER = 40;

interface UserDailyBucket {
  dateKey: string;
  count: number;
}

const userBuckets = new Map<string, UserDailyBucket>();

export function getPacificDateKey(nowMs: number = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(nowMs));
}

export function getConfiguredDailyUserLimit(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const parsed = Number(env.DAILY_LIMIT_PER_USER);
  if (!Number.isFinite(parsed) || parsed < 1) {
    return DEFAULT_DAILY_LIMIT_PER_USER;
  }
  return Math.floor(parsed);
}

export interface UserLimitCheckResult {
  allowed: boolean;
  unlimited: boolean;
  used: number;
  limit: number;
  remaining: number;
  dateKey: string;
}

export function checkUserDailyLimit(
  uid: string,
  options: { isOwner: boolean; limit?: number; nowMs?: number },
): UserLimitCheckResult {
  const limit = options.limit ?? getConfiguredDailyUserLimit();
  const dateKey = getPacificDateKey(options.nowMs ?? Date.now());

  if (options.isOwner) {
    return {
      allowed: true,
      unlimited: true,
      used: 0,
      limit,
      remaining: Number.MAX_SAFE_INTEGER,
      dateKey,
    };
  }

  const bucket = userBuckets.get(uid);
  const used = bucket && bucket.dateKey === dateKey ? bucket.count : 0;

  return {
    allowed: used < limit,
    unlimited: false,
    used,
    limit,
    remaining: Math.max(0, limit - used),
    dateKey,
  };
}

export function consumeUserDailyRequest(
  uid: string,
  options: { isOwner: boolean; limit?: number; nowMs?: number },
): UserLimitCheckResult {
  const status = checkUserDailyLimit(uid, options);
  if (options.isOwner) {
    return status;
  }
  if (!status.allowed) {
    return status;
  }

  const nextUsed = status.used + 1;
  userBuckets.set(uid, {
    dateKey: status.dateKey,
    count: nextUsed,
  });

  return {
    allowed: true,
    unlimited: false,
    used: nextUsed,
    limit: status.limit,
    remaining: Math.max(0, status.limit - nextUsed),
    dateKey: status.dateKey,
  };
}

export function clearUserDailyLimits(): void {
  userBuckets.clear();
}
