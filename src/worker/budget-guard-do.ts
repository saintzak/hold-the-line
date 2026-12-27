import { DurableObject } from "cloudflare:workers";
import {
  CALLER_WINDOW_MS,
  LEASE_TTL_MS,
  LINK_CODE_TTL_MS,
  MAX_CONCURRENT_LIVE_CALLS,
  checkRateLimit,
  consumeAuthAttempt,
  evaluateAndAcquireLiveCall,
  evaluateInboundMenuPermit,
  getDailyLiveSecondsLimit,
  getMinBalanceUsd,
  getUtcDayKey,
  isRateLimited,
  registerBoardLinkSafe,
  refundAuthAttempt,
  releaseLiveCallLease,
  resolveAndRefreshBoardLink,
  type ActiveCallLease,
  type BudgetStore,
  type LinkCodeRecord,
  type LiveCallPermit,
  type QuotaRow,
  type RateLimitResult,
  type RateLimitRow
} from "./budget-logic";

export {
  CALLER_WINDOW_MS,
  MAX_CALLS_PER_CALLER_WINDOW,
  MAX_CONCURRENT_LIVE_CALLS,
  MAX_DAILY_LIVE_SECONDS,
  MAX_OUTBOUND_PER_DEST_WINDOW
} from "./budget-logic";
export type { LiveCallPermit } from "./budget-logic";

export const BALANCE_CACHE_TTL_MS = 60 * 1000;

export interface AppEnv {
  ASSETS: Fetcher;
  CALL_SESSION_DO: DurableObjectNamespace;
  BUDGET_GUARD_DO: DurableObjectNamespace<BudgetGuardDO>;
  TWILIO_ACCOUNT_SID?: string;
  TWILIO_AUTH_TOKEN?: string;
  TWILIO_PHONE_NUMBER?: string;
  TWILIO_TWIML_APP_SID?: string;
  TWILIO_API_KEY_SID?: string;
  TWILIO_API_KEY_SECRET?: string;
  GROQ_API_KEY?: string;
  GEMINI_API_KEY?: string;
  JUDGE_ACCESS_CODE?: string;
  CALLER_HASH_SALT?: string;
  OUTBOUND_ENABLED?: string;
  KILL_SWITCH?: string;
}

export interface BalanceStatus {
  ok: boolean;
  balanceUsd: number | null;
}

class SqlBudgetStore implements BudgetStore {
  constructor(private readonly sql: SqlStorage) {}

  pruneExpired(nowMs: number): void {
    this.sql.exec(
      "DELETE FROM active_calls WHERE ? - started_at_ms > ?",
      nowMs,
      LEASE_TTL_MS
    );
    this.sql.exec("DELETE FROM link_codes WHERE expires_at_ms <= ?", nowMs);
    this.sql.exec(
      "DELETE FROM rate_limits WHERE ? - window_start_ms > ?",
      nowMs,
      24 * 60 * 60 * 1000
    );
    this.sql.exec(
      "DELETE FROM caller_quotas WHERE ? - window_start_ms >= ?",
      nowMs,
      CALLER_WINDOW_MS
    );
    this.sql.exec(
      "DELETE FROM dest_quotas WHERE ? - window_start_ms >= ?",
      nowMs,
      CALLER_WINDOW_MS
    );
  }

  getDailySeconds(dayUtc: string): number {
    const row = this.sql
      .exec<{ total_seconds: number }>(
        "SELECT total_seconds FROM daily_usage WHERE day_utc = ?",
        dayUtc
      )
      .toArray()[0];
    return row?.total_seconds ?? 0;
  }

  addDailySeconds(dayUtc: string, addSeconds: number): void {
    this.sql.exec(
      `INSERT INTO daily_usage (day_utc, total_seconds)
       VALUES (?, ?)
       ON CONFLICT(day_utc) DO UPDATE SET
         total_seconds = total_seconds + excluded.total_seconds`,
      dayUtc,
      addSeconds
    );
  }

  countActiveCallsExcluding(leaseId: string): number {
    const row = this.sql
      .exec<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM active_calls WHERE lease_id != ?",
        leaseId
      )
      .toArray()[0];
    return row?.cnt ?? 0;
  }

  countAllActiveCalls(): number {
    const row = this.sql
      .exec<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM active_calls")
      .toArray()[0];
    return row?.cnt ?? 0;
  }

  getActiveCall(leaseId: string): ActiveCallLease | null {
    const row = this.sql
      .exec<{ lease_id: string; channel: string; started_at_ms: number }>(
        "SELECT lease_id, channel, started_at_ms FROM active_calls WHERE lease_id = ?",
        leaseId
      )
      .toArray()[0];
    if (!row) return null;
    return {
      leaseId: row.lease_id,
      channel: row.channel,
      startedAtMs: row.started_at_ms
    };
  }

  upsertActiveCall(lease: ActiveCallLease): void {
    this.sql.exec(
      `INSERT INTO active_calls (lease_id, channel, started_at_ms)
       VALUES (?, ?, ?)
       ON CONFLICT(lease_id) DO UPDATE SET
         channel = excluded.channel,
         started_at_ms = excluded.started_at_ms`,
      lease.leaseId,
      lease.channel,
      lease.startedAtMs
    );
  }

  deleteActiveCall(leaseId: string): void {
    this.sql.exec("DELETE FROM active_calls WHERE lease_id = ?", leaseId);
  }

  getCallerQuota(callerHash: string): QuotaRow | null {
    const row = this.sql
      .exec<{ window_start_ms: number; call_count: number }>(
        "SELECT window_start_ms, call_count FROM caller_quotas WHERE caller_hash = ?",
        callerHash
      )
      .toArray()[0];
    if (!row) return null;
    return { windowStartMs: row.window_start_ms, callCount: row.call_count };
  }

  upsertCallerQuota(callerHash: string, row: QuotaRow): void {
    this.sql.exec(
      `INSERT INTO caller_quotas (caller_hash, window_start_ms, call_count)
       VALUES (?, ?, ?)
       ON CONFLICT(caller_hash) DO UPDATE SET
         window_start_ms = excluded.window_start_ms,
         call_count = excluded.call_count`,
      callerHash,
      row.windowStartMs,
      row.callCount
    );
  }

  getDestQuota(destHash: string): QuotaRow | null {
    const row = this.sql
      .exec<{ window_start_ms: number; call_count: number }>(
        "SELECT window_start_ms, call_count FROM dest_quotas WHERE dest_hash = ?",
        destHash
      )
      .toArray()[0];
    if (!row) return null;
    return { windowStartMs: row.window_start_ms, callCount: row.call_count };
  }

  upsertDestQuota(destHash: string, row: QuotaRow): void {
    this.sql.exec(
      `INSERT INTO dest_quotas (dest_hash, window_start_ms, call_count)
       VALUES (?, ?, ?)
       ON CONFLICT(dest_hash) DO UPDATE SET
         window_start_ms = excluded.window_start_ms,
         call_count = excluded.call_count`,
      destHash,
      row.windowStartMs,
      row.callCount
    );
  }

  getRateLimit(bucketKey: string): RateLimitRow | null {
    const row = this.sql
      .exec<{ window_start_ms: number; hit_count: number }>(
        "SELECT window_start_ms, hit_count FROM rate_limits WHERE bucket_key = ?",
        bucketKey
      )
      .toArray()[0];
    if (!row) return null;
    return { windowStartMs: row.window_start_ms, hitCount: row.hit_count };
  }

  upsertRateLimit(bucketKey: string, row: RateLimitRow): void {
    this.sql.exec(
      `INSERT INTO rate_limits (bucket_key, window_start_ms, hit_count)
       VALUES (?, ?, ?)
       ON CONFLICT(bucket_key) DO UPDATE SET
         window_start_ms = excluded.window_start_ms,
         hit_count = excluded.hit_count`,
      bucketKey,
      row.windowStartMs,
      row.hitCount
    );
  }

  getBoardLink(linkCode: string, nowMs: number): LinkCodeRecord | null {
    const row = this.sql
      .exec<{
        link_code: string;
        board_id: string;
        scenario_id: string;
        expires_at_ms: number;
      }>(
        "SELECT link_code, board_id, scenario_id, expires_at_ms FROM link_codes WHERE link_code = ? AND expires_at_ms > ?",
        linkCode.trim(),
        nowMs
      )
      .toArray()[0];
    if (!row) return null;
    return {
      linkCode: row.link_code,
      boardId: row.board_id,
      scenarioId: row.scenario_id,
      expiresAtMs: row.expires_at_ms
    };
  }

  insertOrKeepBoardLink(record: LinkCodeRecord): void {
    this.sql.exec(
      `INSERT INTO link_codes (link_code, board_id, scenario_id, expires_at_ms)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(link_code) DO UPDATE SET
         scenario_id = excluded.scenario_id,
         expires_at_ms = excluded.expires_at_ms
       WHERE link_codes.board_id = excluded.board_id`,
      record.linkCode,
      record.boardId,
      record.scenarioId,
      record.expiresAtMs
    );
  }

  refreshBoardLinkExpiry(
    linkCode: string,
    boardId: string,
    expiresAtMs: number
  ): void {
    this.sql.exec(
      "UPDATE link_codes SET expires_at_ms = ? WHERE link_code = ? AND board_id = ?",
      expiresAtMs,
      linkCode.trim(),
      boardId
    );
  }
}

export class BudgetGuardDO extends DurableObject<AppEnv> {
  private readonly store: SqlBudgetStore;

  constructor(ctx: DurableObjectState, env: AppEnv) {
    super(ctx, env);
    this.store = new SqlBudgetStore(this.ctx.storage.sql);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS caller_quotas (
          caller_hash TEXT PRIMARY KEY,
          window_start_ms INTEGER NOT NULL,
          call_count INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS dest_quotas (
          dest_hash TEXT PRIMARY KEY,
          window_start_ms INTEGER NOT NULL,
          call_count INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS active_calls (
          lease_id TEXT PRIMARY KEY,
          channel TEXT NOT NULL,
          started_at_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS daily_usage (
          day_utc TEXT PRIMARY KEY,
          total_seconds INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS link_codes (
          link_code TEXT PRIMARY KEY,
          board_id TEXT NOT NULL,
          scenario_id TEXT NOT NULL,
          expires_at_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS balance_cache (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          balance_usd REAL NOT NULL,
          checked_at_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS rate_limits (
          bucket_key TEXT PRIMARY KEY,
          window_start_ms INTEGER NOT NULL,
          hit_count INTEGER NOT NULL
        );
      `);
    });
  }

  async purgeExpiredRecords(): Promise<void> {
    this.store.pruneExpired(Date.now());
  }

  async registerBoardLink(
    linkCode: string,
    boardId: string,
    scenarioId: string
  ): Promise<boolean> {
    return registerBoardLinkSafe(
      this.store,
      linkCode,
      boardId,
      scenarioId,
      Date.now()
    );
  }

  async refreshBoardLink(
    linkCode: string,
    boardId: string,
    scenarioId: string
  ): Promise<void> {
    const now = Date.now();
    this.store.pruneExpired(now);
    const existing = this.store.getBoardLink(linkCode, now);
    if (!existing) {
      this.store.insertOrKeepBoardLink({
        linkCode,
        boardId,
        scenarioId,
        expiresAtMs: now + LINK_CODE_TTL_MS
      });
      return;
    }
    this.store.refreshBoardLinkExpiry(
      linkCode,
      boardId,
      now + LINK_CODE_TTL_MS
    );
  }

  async resolveBoardLink(
    linkCode: string
  ): Promise<{ boardId: string; scenarioId: string } | null> {
    return resolveAndRefreshBoardLink(this.store, linkCode, Date.now());
  }

  async checkBalanceFloor(): Promise<BalanceStatus> {
    if (this.env.KILL_SWITCH === "true") {
      return { ok: false, balanceUsd: 0 };
    }

    const sid = this.env.TWILIO_ACCOUNT_SID?.trim();
    const token = this.env.TWILIO_AUTH_TOKEN?.trim();
    if (!sid || !token) {
      return { ok: true, balanceUsd: null };
    }

    const now = Date.now();
    const minBalanceUsd = getMinBalanceUsd(now);
    const cached = this.ctx.storage.sql
      .exec<{ balance_usd: number; checked_at_ms: number }>(
        "SELECT balance_usd, checked_at_ms FROM balance_cache WHERE id = 1"
      )
      .toArray()[0];

    if (cached && now - cached.checked_at_ms < BALANCE_CACHE_TTL_MS) {
      return {
        ok: cached.balance_usd >= minBalanceUsd,
        balanceUsd: cached.balance_usd
      };
    }

    try {
      const credentials = btoa(`${sid}:${token}`);
      const res = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(
          sid
        )}/Balance.json`,
        {
          headers: { Authorization: `Basic ${credentials}` }
        }
      );
      if (!res.ok) {
        const cachedOk = cached
          ? cached.balance_usd >= minBalanceUsd
          : true;
        return { ok: cachedOk, balanceUsd: cached?.balance_usd ?? null };
      }
      const data = (await res.json()) as { balance?: string };
      const parsed = Number.parseFloat(data.balance ?? "");
      if (!Number.isFinite(parsed)) {
        const cachedOk = cached
          ? cached.balance_usd >= minBalanceUsd
          : true;
        return { ok: cachedOk, balanceUsd: cached?.balance_usd ?? null };
      }
      this.ctx.storage.sql.exec(
        `INSERT INTO balance_cache (id, balance_usd, checked_at_ms)
         VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           balance_usd = excluded.balance_usd,
           checked_at_ms = excluded.checked_at_ms`,
        parsed,
        now
      );
      return {
        ok: parsed >= minBalanceUsd,
        balanceUsd: parsed
      };
    } catch {
      const cachedOk = cached
        ? cached.balance_usd >= minBalanceUsd
        : true;
      return { ok: cachedOk, balanceUsd: cached?.balance_usd ?? null };
    }
  }

  async checkAndAcquireLiveCall(params: {
    leaseId: string;
    channel: "pstn" | "webrtc" | "outbound";
    callerHash?: string;
    destHash?: string;
  }): Promise<LiveCallPermit> {
    const balance = await this.checkBalanceFloor();
    return evaluateAndAcquireLiveCall(this.store, {
      ...params,
      balanceOk: balance.ok,
      killSwitchActive: this.env.KILL_SWITCH === "true",
      nowMs: Date.now()
    });
  }

  async canAcceptInboundMenu(): Promise<LiveCallPermit> {
    const balance = await this.checkBalanceFloor();
    return evaluateInboundMenuPermit(this.store, {
      balanceOk: balance.ok,
      killSwitchActive: this.env.KILL_SWITCH === "true",
      nowMs: Date.now()
    });
  }

  async canMintWebRtcToken(): Promise<LiveCallPermit> {
    if (this.env.KILL_SWITCH === "true") {
      return { allowed: false, reason: "Simulation line paused by kill switch." };
    }
    const balance = await this.checkBalanceFloor();
    if (!balance.ok) {
      return {
        allowed: false,
        reason: "Simulation promotional credit floor reached."
      };
    }

    const now = Date.now();
    this.store.pruneExpired(now);
    if (
      this.store.getDailySeconds(getUtcDayKey(now)) >=
      getDailyLiveSecondsLimit(now)
    ) {
      return {
        allowed: false,
        reason: "Daily live telephony demo minutes exhausted."
      };
    }

    if (this.store.countAllActiveCalls() >= MAX_CONCURRENT_LIVE_CALLS) {
      return {
        allowed: false,
        reason: "All live demo lines are currently busy; please retry shortly."
      };
    }
    return { allowed: true };
  }

  async releaseLiveCall(
    leaseId: string,
    durationSeconds: number
  ): Promise<number> {
    return releaseLiveCallLease(
      this.store,
      leaseId,
      durationSeconds,
      Date.now()
    );
  }

  async hasActiveLease(leaseId: string): Promise<boolean> {
    this.store.pruneExpired(Date.now());
    return this.store.getActiveCall(leaseId) !== null;
  }

  async isRateLimited(
    bucketKey: string,
    maxHits: number,
    windowMs: number
  ): Promise<boolean> {
    return isRateLimited(this.store, bucketKey, maxHits, windowMs, Date.now());
  }

  async checkRateLimit(
    bucketKey: string,
    maxHits: number,
    windowMs: number
  ): Promise<RateLimitResult> {
    return checkRateLimit(this.store, bucketKey, maxHits, windowMs, Date.now());
  }

  async consumeAuthAttempt(ipBucketKey: string): Promise<RateLimitResult> {
    return consumeAuthAttempt(this.store, ipBucketKey, Date.now());
  }

  async refundAuthAttempt(ipBucketKey: string): Promise<void> {
    refundAuthAttempt(this.store, ipBucketKey, Date.now());
  }
}
