import { DurableObject } from "cloudflare:workers";

const CALLER_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_CALLS_PER_CALLER_WINDOW = 6;
const ARMED_SESSION_TTL_MS = 5 * 60 * 1000;
const LOCK_TTL_MS = 5 * 60 * 1000;
const BALANCE_CACHE_TTL_MS = 60 * 1000;
const MIN_SAFE_BALANCE_USD = 4.0;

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
  KILL_SWITCH?: string;
}

export interface InboundPermitResult {
  allowed: boolean;
  reason?: string;
  linkedSessionCode: string | null;
}

export interface BalanceStatus {
  ok: boolean;
  balanceUsd: number | null;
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
        CREATE TABLE IF NOT EXISTS active_locks (
          code_hash TEXT PRIMARY KEY,
          channel TEXT NOT NULL,
          acquired_at_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS pending_pstn_links (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          session_code TEXT NOT NULL,
          armed_at_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS balance_cache (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          balance_usd REAL NOT NULL,
          checked_at_ms INTEGER NOT NULL
        );
      `);
    });
  }

  async registerPendingPstnSession(sessionCode: string): Promise<void> {
    const now = Date.now();
    this.ctx.storage.sql.exec(
      `INSERT INTO pending_pstn_links (id, session_code, armed_at_ms)
       VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         session_code = excluded.session_code,
         armed_at_ms = excluded.armed_at_ms`,
      sessionCode,
      now
    );
  }

  async consumePendingPstnSession(): Promise<string | null> {
    const now = Date.now();
    const rows = this.ctx.storage.sql
      .exec<{ session_code: string; armed_at_ms: number }>(
        "SELECT session_code, armed_at_ms FROM pending_pstn_links WHERE id = 1"
      )
      .toArray();
    const row = rows[0];
    if (!row) return null;
    if (now - row.armed_at_ms > ARMED_SESSION_TTL_MS) {
      this.ctx.storage.sql.exec("DELETE FROM pending_pstn_links WHERE id = 1");
      return null;
    }
    this.ctx.storage.sql.exec("DELETE FROM pending_pstn_links WHERE id = 1");
    return row.session_code;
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

  async checkAndRecordInbound(callerHash: string): Promise<InboundPermitResult> {
    if (this.env.KILL_SWITCH === "true") {
      return {
        allowed: false,
        reason: "Simulation line paused by kill switch.",
        linkedSessionCode: null
      };
    }

    const balance = await this.checkBalanceFloor();
    if (!balance.ok) {
      return {
        allowed: false,
        reason: "Simulation promotional budget floor reached.",
        linkedSessionCode: null
      };
    }

    const now = Date.now();
    const existing = this.ctx.storage.sql
      .exec<{ window_start_ms: number; call_count: number }>(
        "SELECT window_start_ms, call_count FROM caller_quotas WHERE caller_hash = ?",
        callerHash
      )
      .toArray()[0];

    if (!existing || now - existing.window_start_ms >= CALLER_WINDOW_MS) {
      this.ctx.storage.sql.exec(
        `INSERT INTO caller_quotas (caller_hash, window_start_ms, call_count)
         VALUES (?, ?, 1)
         ON CONFLICT(caller_hash) DO UPDATE SET
           window_start_ms = excluded.window_start_ms,
           call_count = 1`,
        callerHash,
        now
      );
    } else if (existing.call_count >= MAX_CALLS_PER_CALLER_WINDOW) {
      return {
        allowed: false,
        reason: "Daily caller demo quota reached.",
        linkedSessionCode: null
      };
    } else {
      this.ctx.storage.sql.exec(
        "UPDATE caller_quotas SET call_count = call_count + 1 WHERE caller_hash = ?",
        callerHash
      );
    }

    const linkedSessionCode = await this.consumePendingPstnSession();
    return { allowed: true, linkedSessionCode };
  }

  async acquireAccessLock(
    codeHash: string,
    channel: "webrtc" | "outbound"
  ): Promise<{ acquired: boolean; reason?: string }> {
    if (this.env.KILL_SWITCH === "true") {
      return { acquired: false, reason: "Line paused by kill switch." };
    }

    const balance = await this.checkBalanceFloor();
    if (!balance.ok) {
      return {
        acquired: false,
        reason: "Promotional credit floor reached; use the $0 local simulator."
      };
    }

    const now = Date.now();
    const existing = this.ctx.storage.sql
      .exec<{ acquired_at_ms: number }>(
        "SELECT acquired_at_ms FROM active_locks WHERE code_hash = ?",
        codeHash
      )
      .toArray()[0];

    if (existing && now - existing.acquired_at_ms < LOCK_TTL_MS) {
      if (now - existing.acquired_at_ms < 5_000) {
        return {
          acquired: false,
          reason: "Please wait a few seconds between call triggers."
        };
      }
      return {
        acquired: false,
        reason: "An active call for this access code is already running."
      };
    }

    this.ctx.storage.sql.exec(
      `INSERT INTO active_locks (code_hash, channel, acquired_at_ms)
       VALUES (?, ?, ?)
       ON CONFLICT(code_hash) DO UPDATE SET
         channel = excluded.channel,
         acquired_at_ms = excluded.acquired_at_ms`,
      codeHash,
      channel,
      now
    );

    return { acquired: true };
  }

  async releaseAccessLock(codeHash: string): Promise<void> {
    this.ctx.storage.sql.exec(
      "DELETE FROM active_locks WHERE code_hash = ?",
      codeHash
    );
  }
}
