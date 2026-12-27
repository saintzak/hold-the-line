export const CALLER_WINDOW_MS = 24 * 60 * 60 * 1000;
// Post-call retry and next-scenario legs each count as one call.
export const MAX_CALLS_PER_CALLER_WINDOW = 12;
export const MAX_OUTBOUND_PER_DEST_WINDOW = 3;
export const MAX_CONCURRENT_LIVE_CALLS = 3;
export const PRE_JUDGING_DAILY_LIVE_SECONDS = 15 * 60;
export const MAX_DAILY_LIVE_SECONDS = 45 * 60;
export const JUDGING_START_UTC_MS = Date.UTC(2027, 1, 4, 0, 0, 0);
export const JUDGING_END_UTC_MS = Date.UTC(2027, 1, 17, 8, 0, 0);
export const LEASE_TTL_MS = 6 * 60 * 1000;
export const LINK_CODE_TTL_MS = 6 * 60 * 60 * 1000;
export const MIN_SAFE_BALANCE_USD = 1.0;
// Balance held back for judges; earlier calls stop once it is reached.
export const JUDGING_RESERVE_USD = 18.0;

export function getMinBalanceUsd(nowMs: number): number {
  return nowMs < JUDGING_START_UTC_MS
    ? JUDGING_RESERVE_USD
    : MIN_SAFE_BALANCE_USD;
}

export function getDailyLiveSecondsLimit(nowMs: number): number {
  if (nowMs >= JUDGING_START_UTC_MS && nowMs <= JUDGING_END_UTC_MS) {
    return MAX_DAILY_LIVE_SECONDS;
  }
  return PRE_JUDGING_DAILY_LIVE_SECONDS;
}

export interface ActiveCallLease {
  leaseId: string;
  channel: string;
  startedAtMs: number;
}

export interface QuotaRow {
  windowStartMs: number;
  callCount: number;
}

export interface RateLimitRow {
  windowStartMs: number;
  hitCount: number;
}

export interface LinkCodeRecord {
  linkCode: string;
  boardId: string;
  scenarioId: string;
  expiresAtMs: number;
}

export interface BudgetStore {
  pruneExpired(nowMs: number): void;
  getDailySeconds(dayUtc: string): number;
  addDailySeconds(dayUtc: string, addSeconds: number): void;
  countActiveCallsExcluding(leaseId: string): number;
  countAllActiveCalls(): number;
  getActiveCall(leaseId: string): ActiveCallLease | null;
  upsertActiveCall(lease: ActiveCallLease): void;
  deleteActiveCall(leaseId: string): void;
  getCallerQuota(callerHash: string): QuotaRow | null;
  upsertCallerQuota(callerHash: string, row: QuotaRow): void;
  getDestQuota(destHash: string): QuotaRow | null;
  upsertDestQuota(destHash: string, row: QuotaRow): void;
  getRateLimit(bucketKey: string): RateLimitRow | null;
  upsertRateLimit(bucketKey: string, row: RateLimitRow): void;
  getBoardLink(linkCode: string, nowMs: number): LinkCodeRecord | null;
  insertOrKeepBoardLink(record: LinkCodeRecord): void;
  refreshBoardLinkExpiry(
    linkCode: string,
    boardId: string,
    expiresAtMs: number
  ): void;
}

export interface LiveCallPermit {
  allowed: boolean;
  reason?: string;
}

export function getUtcDayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function evaluateAndAcquireLiveCall(
  store: BudgetStore,
  params: {
    leaseId: string;
    channel: "pstn" | "webrtc" | "outbound";
    callerHash?: string;
    destHash?: string;
    balanceOk: boolean;
    killSwitchActive: boolean;
    nowMs: number;
  }
): LiveCallPermit {
  if (params.killSwitchActive) {
    return { allowed: false, reason: "Simulation line paused by kill switch." };
  }
  if (!params.balanceOk) {
    return {
      allowed: false,
      reason: "Simulation promotional credit floor reached."
    };
  }

  store.pruneExpired(params.nowMs);

  const dayKey = getUtcDayKey(params.nowMs);
  if (store.getDailySeconds(dayKey) >= getDailyLiveSecondsLimit(params.nowMs)) {
    return {
      allowed: false,
      reason: "Daily live telephony demo minutes exhausted."
    };
  }

  if (store.countActiveCallsExcluding(params.leaseId) >= MAX_CONCURRENT_LIVE_CALLS) {
    return {
      allowed: false,
      reason: "All live demo lines are currently busy; please retry shortly."
    };
  }

  if (params.callerHash) {
    const callerRow = store.getCallerQuota(params.callerHash);
    if (!callerRow || params.nowMs - callerRow.windowStartMs >= CALLER_WINDOW_MS) {
      store.upsertCallerQuota(params.callerHash, {
        windowStartMs: params.nowMs,
        callCount: 1
      });
    } else if (callerRow.callCount >= MAX_CALLS_PER_CALLER_WINDOW) {
      return {
        allowed: false,
        reason: "Daily caller demo quota reached."
      };
    } else {
      store.upsertCallerQuota(params.callerHash, {
        windowStartMs: callerRow.windowStartMs,
        callCount: callerRow.callCount + 1
      });
    }
  }

  if (params.destHash) {
    const destRow = store.getDestQuota(params.destHash);
    if (!destRow || params.nowMs - destRow.windowStartMs >= CALLER_WINDOW_MS) {
      store.upsertDestQuota(params.destHash, {
        windowStartMs: params.nowMs,
        callCount: 1
      });
    } else if (destRow.callCount >= MAX_OUTBOUND_PER_DEST_WINDOW) {
      return {
        allowed: false,
        reason: "Daily outbound quota reached for this destination number."
      };
    } else {
      store.upsertDestQuota(params.destHash, {
        windowStartMs: destRow.windowStartMs,
        callCount: destRow.callCount + 1
      });
    }
  }

  store.upsertActiveCall({
    leaseId: params.leaseId,
    channel: params.channel,
    startedAtMs: params.nowMs
  });

  return { allowed: true };
}

export function evaluateInboundMenuPermit(
  store: BudgetStore,
  params: {
    balanceOk: boolean;
    killSwitchActive: boolean;
    nowMs: number;
  }
): LiveCallPermit {
  if (params.killSwitchActive) {
    return { allowed: false, reason: "Simulation line paused by kill switch." };
  }
  if (!params.balanceOk) {
    return {
      allowed: false,
      reason: "Simulation promotional credit floor reached."
    };
  }
  store.pruneExpired(params.nowMs);
  if (
    store.getDailySeconds(getUtcDayKey(params.nowMs)) >=
    getDailyLiveSecondsLimit(params.nowMs)
  ) {
    return {
      allowed: false,
      reason: "Daily live telephony demo minutes exhausted."
    };
  }
  if (store.countAllActiveCalls() >= MAX_CONCURRENT_LIVE_CALLS) {
    return {
      allowed: false,
      reason: "All live demo lines are currently busy; please retry shortly."
    };
  }
  return { allowed: true };
}

export function releaseLiveCallLease(
  store: BudgetStore,
  leaseId: string,
  reportedDurationSeconds: number,
  nowMs: number
): number {
  const existing = store.getActiveCall(leaseId);
  store.deleteActiveCall(leaseId);
  if (!existing) {
    return 0;
  }

  const serverElapsedSeconds = Math.max(
    0,
    Math.round((nowMs - existing.startedAtMs) / 1000)
  );
  const safeReported = Number.isFinite(reportedDurationSeconds)
    ? Math.max(0, Math.round(reportedDurationSeconds))
    : 0;
  const billedSeconds = Math.min(
    360,
    Math.max(serverElapsedSeconds, safeReported)
  );

  if (billedSeconds > 0) {
    store.addDailySeconds(getUtcDayKey(nowMs), billedSeconds);
  }
  return billedSeconds;
}

export function registerBoardLinkSafe(
  store: BudgetStore,
  linkCode: string,
  boardId: string,
  scenarioId: string,
  nowMs: number
): boolean {
  store.pruneExpired(nowMs);
  const existing = store.getBoardLink(linkCode, nowMs);
  if (existing && existing.boardId !== boardId) {
    return false;
  }
  store.insertOrKeepBoardLink({
    linkCode,
    boardId,
    scenarioId,
    expiresAtMs: nowMs + LINK_CODE_TTL_MS
  });
  return true;
}

export function resolveAndRefreshBoardLink(
  store: BudgetStore,
  linkCode: string,
  nowMs: number
): { boardId: string; scenarioId: string } | null {
  store.pruneExpired(nowMs);
  const record = store.getBoardLink(linkCode, nowMs);
  if (!record) return null;
  store.refreshBoardLinkExpiry(
    linkCode,
    record.boardId,
    nowMs + LINK_CODE_TTL_MS
  );
  return { boardId: record.boardId, scenarioId: record.scenarioId };
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAtMs: number;
}

export function isRateLimited(
  store: BudgetStore,
  bucketKey: string,
  maxHits: number,
  windowMs: number,
  nowMs: number
): boolean {
  const existing = store.getRateLimit(bucketKey);
  if (!existing || nowMs - existing.windowStartMs >= windowMs) {
    return false;
  }
  return existing.hitCount >= maxHits;
}

export const AUTH_ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
export const MAX_AUTH_ATTEMPTS_PER_IP = 10;
export const MAX_AUTH_ATTEMPTS_GLOBAL = 200;

export function checkRateLimit(
  store: BudgetStore,
  bucketKey: string,
  maxHits: number,
  windowMs: number,
  nowMs: number
): RateLimitResult {
  store.pruneExpired(nowMs);
  const existing = store.getRateLimit(bucketKey);
  if (!existing || nowMs - existing.windowStartMs >= windowMs) {
    if (maxHits <= 0) {
      return { allowed: false, remaining: 0, resetAtMs: nowMs + windowMs };
    }
    store.upsertRateLimit(bucketKey, { windowStartMs: nowMs, hitCount: 1 });
    return {
      allowed: true,
      remaining: maxHits - 1,
      resetAtMs: nowMs + windowMs
    };
  }

  if (existing.hitCount >= maxHits) {
    return {
      allowed: false,
      remaining: 0,
      resetAtMs: existing.windowStartMs + windowMs
    };
  }

  const nextCount = existing.hitCount + 1;
  store.upsertRateLimit(bucketKey, {
    windowStartMs: existing.windowStartMs,
    hitCount: nextCount
  });
  return {
    allowed: true,
    remaining: Math.max(0, maxHits - nextCount),
    resetAtMs: existing.windowStartMs + windowMs
  };
}

export function consumeAuthAttempt(
  store: BudgetStore,
  ipBucketKey: string,
  nowMs: number,
  maxPerIp = MAX_AUTH_ATTEMPTS_PER_IP,
  maxGlobal = MAX_AUTH_ATTEMPTS_GLOBAL,
  windowMs = AUTH_ATTEMPT_WINDOW_MS
): RateLimitResult {
  store.pruneExpired(nowMs);
  const globalBucketKey = "auth-attempt:global";

  const ipExisting = store.getRateLimit(ipBucketKey);
  const ipActive = ipExisting && nowMs - ipExisting.windowStartMs < windowMs;
  if (ipActive && ipExisting.hitCount >= maxPerIp) {
    return {
      allowed: false,
      remaining: 0,
      resetAtMs: ipExisting.windowStartMs + windowMs
    };
  }

  const globalExisting = store.getRateLimit(globalBucketKey);
  const globalActive =
    globalExisting && nowMs - globalExisting.windowStartMs < windowMs;
  if (globalActive && globalExisting.hitCount >= maxGlobal) {
    return {
      allowed: false,
      remaining: 0,
      resetAtMs: globalExisting.windowStartMs + windowMs
    };
  }

  const ipRes = checkRateLimit(store, ipBucketKey, maxPerIp, windowMs, nowMs);
  const globalRes = checkRateLimit(
    store,
    globalBucketKey,
    maxGlobal,
    windowMs,
    nowMs
  );
  return {
    allowed: ipRes.allowed && globalRes.allowed,
    remaining: Math.min(ipRes.remaining, globalRes.remaining),
    resetAtMs: Math.min(ipRes.resetAtMs, globalRes.resetAtMs)
  };
}

export function refundAuthAttempt(
  store: BudgetStore,
  ipBucketKey: string,
  nowMs: number,
  windowMs = AUTH_ATTEMPT_WINDOW_MS
): void {
  for (const key of [ipBucketKey, "auth-attempt:global"]) {
    const existing = store.getRateLimit(key);
    if (existing && nowMs - existing.windowStartMs < windowMs && existing.hitCount > 0) {
      store.upsertRateLimit(key, {
        windowStartMs: existing.windowStartMs,
        hitCount: existing.hitCount - 1
      });
    }
  }
}
