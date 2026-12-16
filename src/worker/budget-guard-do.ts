import { DurableObject } from "cloudflare:workers";

export const CALLER_WINDOW_MS = 24 * 60 * 60 * 1000;
export const MAX_CALLS_PER_CALLER_WINDOW = 6;
export const MAX_OUTBOUND_PER_DEST_WINDOW = 3;
export const MAX_CONCURRENT_LIVE_CALLS = 3;
export const MAX_DAILY_LIVE_SECONDS = 45 * 60;
export const LEASE_TTL_MS = 6 * 60 * 1000;
export const LINK_CODE_TTL_MS = 15 * 60 * 1000;
export const BALANCE_CACHE_TTL_MS = 60 * 1000;
export const MIN_SAFE_BALANCE_USD = 4.0;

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

export interface LiveCallPermit {
  allowed: boolean;
  reason?: string;
}

export interface BalanceStatus {
  ok: boolean;
  balanceUsd: number | null;
}

function getUtcDayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export class BudgetGuardDO extends DurableObject<AppEnv> {
  constructor(ctx: DurableObjectState, env: AppEnv) {
    super(ctx, env);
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
      `);
    });
  }

  private pruneExpiredState(nowMs: number): void {
    this.ctx.storage.sql.exec(
      "DELETE FROM active_calls WHERE ? - started_at_ms > ?",
      nowMs,
      LEASE_TTL_MS
    );
    this.ctx.storage.sql.exec(
      "DELETE FROM link_codes WHERE expires_at_ms <= ?",
      nowMs
    );
  }

  async registerBoardLink(
    linkCode: string,
    boardId: string,
    scenarioId: string
  ): Promise<void> {
    const now = Date.now();
    this.pruneExpiredState(now);
    this.ctx.storage.sql.exec(
      `INSERT INTO link_codes (link_code, board_id, scenario_id, expires_at_ms)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(link_code) DO UPDATE SET
         board_id = excluded.board_id,
         scenario_id = excluded.scenario_id,
         expires_at_ms = excluded.expires_at_ms`,
      linkCode,
      boardId,
      scenarioId,
      now + LINK_CODE_TTL_MS
    );
  }

  async resolveBoardLink(
    linkCode: string
  ): Promise<{ boardId: string; scenarioId: string } | null> {
    const now = Date.now();
    this.pruneExpiredState(now);
    const row = this.ctx.storage.sql
      .exec<{ board_id: string; scenario_id: string }>(
        "SELECT board_id, scenario_id FROM link_codes WHERE link_code = ? AND expires_at_ms > ?",
        linkCode.trim(),
        now
      )
      .toArray()[0];
    if (!row) return null;
    this.ctx.storage.sql.exec(
      "UPDATE link_codes SET expires_at_ms = ? WHERE link_code = ?",
      now + LINK_CODE_TTL_MS,
      linkCode.trim()
    );
    return { boardId: row.board_id, scenarioId: row.scenario_id };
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
    const cached = this.ctx.storage.sql
      .exec<{ balance_usd: number; checked_at_ms: number }>(
        "SELECT balance_usd, checked_at_ms FROM balance_cache WHERE id = 1"
      )
      .toArray()[0];

    if (cached && now - cached.checked_at_ms < BALANCE_CACHE_TTL_MS) {
      return {
        ok: cached.balance_usd >= MIN_SAFE_BALANCE_USD,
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
        return { ok: true, balanceUsd: cached?.balance_usd ?? null };
      }
      const data = (await res.json()) as { balance?: string };
      const parsed = Number.parseFloat(data.balance ?? "");
      if (!Number.isFinite(parsed)) {
        return { ok: true, balanceUsd: cached?.balance_usd ?? null };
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
        ok: parsed >= MIN_SAFE_BALANCE_USD,
        balanceUsd: parsed
      };
    } catch {
      return { ok: true, balanceUsd: cached?.balance_usd ?? null };
    }
  }

  async checkAndAcquireLiveCall(params: {
    leaseId: string;
    channel: "pstn" | "webrtc" | "outbound";
    callerHash?: string;
    destHash?: string;
  }): Promise<LiveCallPermit> {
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
    this.pruneExpiredState(now);

    const dayKey = getUtcDayKey(now);
    const usageRow = this.ctx.storage.sql
      .exec<{ total_seconds: number }>(
        "SELECT total_seconds FROM daily_usage WHERE day_utc = ?",
        dayKey
      )
      .toArray()[0];
    if (usageRow && usageRow.total_seconds >= MAX_DAILY_LIVE_SECONDS) {
      return {
        allowed: false,
        reason: "Daily live telephony demo minutes exhausted."
      };
    }

    const activeRow = this.ctx.storage.sql
      .exec<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM active_calls WHERE lease_id != ?",
        params.leaseId
      )
      .toArray()[0];
    if ((activeRow?.cnt ?? 0) >= MAX_CONCURRENT_LIVE_CALLS) {
      return {
        allowed: false,
        reason: "All live demo lines are currently busy; please retry shortly."
      };
    }

    if (params.callerHash) {
      const callerRow = this.ctx.storage.sql
        .exec<{ window_start_ms: number; call_count: number }>(
          "SELECT window_start_ms, call_count FROM caller_quotas WHERE caller_hash = ?",
          params.callerHash
        )
        .toArray()[0];

      if (!callerRow || now - callerRow.window_start_ms >= CALLER_WINDOW_MS) {
        this.ctx.storage.sql.exec(
          `INSERT INTO caller_quotas (caller_hash, window_start_ms, call_count)
           VALUES (?, ?, 1)
           ON CONFLICT(caller_hash) DO UPDATE SET
             window_start_ms = excluded.window_start_ms,
             call_count = 1`,
          params.callerHash,
          now
        );
      } else if (callerRow.call_count >= MAX_CALLS_PER_CALLER_WINDOW) {
        return {
          allowed: false,
          reason: "Daily caller demo quota reached."
        };
      } else {
        this.ctx.storage.sql.exec(
          "UPDATE caller_quotas SET call_count = call_count + 1 WHERE caller_hash = ?",
          params.callerHash
        );
      }
    }

    if (params.destHash) {
      const destRow = this.ctx.storage.sql
        .exec<{ window_start_ms: number; call_count: number }>(
          "SELECT window_start_ms, call_count FROM dest_quotas WHERE dest_hash = ?",
          params.destHash
        )
        .toArray()[0];

      if (!destRow || now - destRow.window_start_ms >= CALLER_WINDOW_MS) {
        this.ctx.storage.sql.exec(
          `INSERT INTO dest_quotas (dest_hash, window_start_ms, call_count)
           VALUES (?, ?, 1)
           ON CONFLICT(dest_hash) DO UPDATE SET
             window_start_ms = excluded.window_start_ms,
             call_count = 1`,
          params.destHash,
          now
        );
      } else if (destRow.call_count >= MAX_OUTBOUND_PER_DEST_WINDOW) {
        return {
          allowed: false,
          reason: "Daily outbound quota reached for this destination number."
        };
      } else {
        this.ctx.storage.sql.exec(
          "UPDATE dest_quotas SET call_count = call_count + 1 WHERE dest_hash = ?",
          params.destHash
        );
      }
    }

    this.ctx.storage.sql.exec(
      `INSERT INTO active_calls (lease_id, channel, started_at_ms)
       VALUES (?, ?, ?)
       ON CONFLICT(lease_id) DO UPDATE SET
         channel = excluded.channel,
         started_at_ms = excluded.started_at_ms`,
      params.leaseId,
      params.channel,
      now
    );

    return { allowed: true };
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
    this.pruneExpiredState(now);
    const dayKey = getUtcDayKey(now);
    const usageRow = this.ctx.storage.sql
      .exec<{ total_seconds: number }>(
        "SELECT total_seconds FROM daily_usage WHERE day_utc = ?",
        dayKey
      )
      .toArray()[0];
    if (usageRow && usageRow.total_seconds >= MAX_DAILY_LIVE_SECONDS) {
      return {
        allowed: false,
        reason: "Daily live telephony demo minutes exhausted."
      };
    }

    const activeRow = this.ctx.storage.sql
      .exec<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM active_calls")
      .toArray()[0];
    if ((activeRow?.cnt ?? 0) >= MAX_CONCURRENT_LIVE_CALLS) {
      return {
        allowed: false,
        reason: "All live demo lines are currently busy; please retry shortly."
      };
    }
    return { allowed: true };
  }

  async releaseLiveCall(leaseId: string, durationSeconds: number): Promise<void> {
    const now = Date.now();
    const existing = this.ctx.storage.sql
      .exec<{ lease_id: string }>(
        "SELECT lease_id FROM active_calls WHERE lease_id = ?",
        leaseId
      )
      .toArray()[0];

    this.ctx.storage.sql.exec(
      "DELETE FROM active_calls WHERE lease_id = ?",
      leaseId
    );

    if (existing && durationSeconds > 0) {
      const clamped = Math.min(360, Math.round(durationSeconds));
      const dayKey = getUtcDayKey(now);
      this.ctx.storage.sql.exec(
        `INSERT INTO daily_usage (day_utc, total_seconds)
         VALUES (?, ?)
         ON CONFLICT(day_utc) DO UPDATE SET
           total_seconds = total_seconds + excluded.total_seconds`,
        dayKey,
        clamped
      );
    }
  }
}
