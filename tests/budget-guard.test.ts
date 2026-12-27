import { describe, expect, it } from "vitest";
import {
  MAX_CALLS_PER_CALLER_WINDOW,
  MAX_CONCURRENT_LIVE_CALLS,
  MAX_DAILY_LIVE_SECONDS,
  checkRateLimit,
  consumeAuthAttempt,
  evaluateAndAcquireLiveCall,
  getUtcDayKey,
  isRateLimited,
  registerBoardLinkSafe,
  refundAuthAttempt,
  releaseLiveCallLease,
  resolveAndRefreshBoardLink,
  type ActiveCallLease,
  type BudgetStore,
  type LinkCodeRecord,
  type QuotaRow,
  type RateLimitRow
} from "../src/worker/budget-logic";

class InMemoryBudgetStore implements BudgetStore {
  private readonly activeCalls = new Map<string, ActiveCallLease>();
  private readonly dailySeconds = new Map<string, number>();
  private readonly callerQuotas = new Map<string, QuotaRow>();
  private readonly destQuotas = new Map<string, QuotaRow>();
  private readonly rateLimits = new Map<string, RateLimitRow>();
  private readonly linkCodes = new Map<string, LinkCodeRecord>();

  pruneExpired(nowMs: number): void {
    for (const [id, lease] of this.activeCalls.entries()) {
      if (nowMs - lease.startedAtMs > 6 * 60 * 1000) {
        this.activeCalls.delete(id);
      }
    }
    for (const [code, rec] of this.linkCodes.entries()) {
      if (rec.expiresAtMs <= nowMs) {
        this.linkCodes.delete(code);
      }
    }
  }

  getDailySeconds(dayUtc: string): number {
    return this.dailySeconds.get(dayUtc) ?? 0;
  }

  addDailySeconds(dayUtc: string, addSeconds: number): void {
    this.dailySeconds.set(
      dayUtc,
      (this.dailySeconds.get(dayUtc) ?? 0) + addSeconds
    );
  }

  countActiveCallsExcluding(leaseId: string): number {
    let count = 0;
    for (const id of this.activeCalls.keys()) {
      if (id !== leaseId) count++;
    }
    return count;
  }

  countAllActiveCalls(): number {
    return this.activeCalls.size;
  }

  getActiveCall(leaseId: string): ActiveCallLease | null {
    return this.activeCalls.get(leaseId) ?? null;
  }

  upsertActiveCall(lease: ActiveCallLease): void {
    this.activeCalls.set(lease.leaseId, lease);
  }

  deleteActiveCall(leaseId: string): void {
    this.activeCalls.delete(leaseId);
  }

  getCallerQuota(callerHash: string): QuotaRow | null {
    return this.callerQuotas.get(callerHash) ?? null;
  }

  upsertCallerQuota(callerHash: string, row: QuotaRow): void {
    this.callerQuotas.set(callerHash, row);
  }

  getDestQuota(destHash: string): QuotaRow | null {
    return this.destQuotas.get(destHash) ?? null;
  }

  upsertDestQuota(destHash: string, row: QuotaRow): void {
    this.destQuotas.set(destHash, row);
  }

  getRateLimit(bucketKey: string): RateLimitRow | null {
    return this.rateLimits.get(bucketKey) ?? null;
  }

  upsertRateLimit(bucketKey: string, row: RateLimitRow): void {
    this.rateLimits.set(bucketKey, row);
  }

  getBoardLink(linkCode: string, nowMs: number): LinkCodeRecord | null {
    const rec = this.linkCodes.get(linkCode) ?? null;
    if (!rec || rec.expiresAtMs <= nowMs) return null;
    return rec;
  }

  insertOrKeepBoardLink(record: LinkCodeRecord): void {
    const existing = this.linkCodes.get(record.linkCode);
    if (existing && existing.boardId !== record.boardId) return;
    this.linkCodes.set(record.linkCode, record);
  }

  refreshBoardLinkExpiry(
    linkCode: string,
    boardId: string,
    expiresAtMs: number
  ): void {
    const rec = this.linkCodes.get(linkCode);
    if (rec && rec.boardId === boardId) {
      rec.expiresAtMs = expiresAtMs;
    }
  }
}

describe("Budget guard leases, concurrency, daily cap & board link collision", () => {
  it("records server-side call duration even when callback reports durationSeconds = 0", () => {
    const store = new InMemoryBudgetStore();
    const t0 = 1_700_000_000_000;

    const permit = evaluateAndAcquireLiveCall(store, {
      leaseId: "CA_TEST_90S",
      channel: "pstn",
      callerHash: "caller-a",
      balanceOk: true,
      killSwitchActive: false,
      nowMs: t0
    });
    expect(permit.allowed).toBe(true);

    const recorded = releaseLiveCallLease(store, "CA_TEST_90S", 0, t0 + 90_000);
    expect(recorded).toBeGreaterThanOrEqual(90);
    expect(store.getDailySeconds(getUtcDayKey(t0 + 90_000))).toBeGreaterThanOrEqual(
      90
    );
  });

  it("enforces MAX_CONCURRENT_LIVE_CALLS = 3 and immediately frees slots on release", () => {
    const store = new InMemoryBudgetStore();
    const t0 = 1_700_000_000_000;

    for (let i = 1; i <= MAX_CONCURRENT_LIVE_CALLS; i++) {
      const p = evaluateAndAcquireLiveCall(store, {
        leaseId: `CA_${i}`,
        channel: "webrtc",
        balanceOk: true,
        killSwitchActive: false,
        nowMs: t0
      });
      expect(p.allowed).toBe(true);
    }

    const fourth = evaluateAndAcquireLiveCall(store, {
      leaseId: "CA_4",
      channel: "webrtc",
      balanceOk: true,
      killSwitchActive: false,
      nowMs: t0 + 1000
    });
    expect(fourth.allowed).toBe(false);

    releaseLiveCallLease(store, "CA_1", 15, t0 + 15_000);
    const afterRelease = evaluateAndAcquireLiveCall(store, {
      leaseId: "CA_4",
      channel: "webrtc",
      balanceOk: true,
      killSwitchActive: false,
      nowMs: t0 + 16_000
    });
    expect(afterRelease.allowed).toBe(true);
  });

  it("refuses calls past the per-caller quota, low balance, and exhausted daily minutes", () => {
    const store = new InMemoryBudgetStore();
    const t0 = 1_700_000_000_000;

    for (let i = 1; i <= MAX_CALLS_PER_CALLER_WINDOW; i++) {
      const p = evaluateAndAcquireLiveCall(store, {
        leaseId: `CALL_${i}`,
        channel: "pstn",
        callerHash: "repeat-caller",
        balanceOk: true,
        killSwitchActive: false,
        nowMs: t0 + i * 1000
      });
      expect(p.allowed).toBe(true);
      releaseLiveCallLease(store, `CALL_${i}`, 10, t0 + i * 1000 + 10_000);
    }

    const overQuota = evaluateAndAcquireLiveCall(store, {
      leaseId: "CALL_OVER_QUOTA",
      channel: "pstn",
      callerHash: "repeat-caller",
      balanceOk: true,
      killSwitchActive: false,
      nowMs: t0 + 100_000
    });
    expect(overQuota.allowed).toBe(false);

    const lowBalance = evaluateAndAcquireLiveCall(store, {
      leaseId: "CALL_LOW",
      channel: "pstn",
      callerHash: "fresh-caller",
      balanceOk: false,
      killSwitchActive: false,
      nowMs: t0 + 100_000
    });
    expect(lowBalance.allowed).toBe(false);

    store.addDailySeconds(getUtcDayKey(t0), MAX_DAILY_LIVE_SECONDS);
    const overDaily = evaluateAndAcquireLiveCall(store, {
      leaseId: "CALL_DAILY",
      channel: "pstn",
      callerHash: "fresh-caller-2",
      balanceOk: true,
      killSwitchActive: false,
      nowMs: t0 + 100_000
    });
    expect(overDaily.allowed).toBe(false);
  });

  it("prevents colliding 6-digit board link codes from hijacking another board", () => {
    const store = new InMemoryBudgetStore();
    const t0 = 1_700_000_000_000;

    expect(
      registerBoardLinkSafe(store, "482910", "board-alpha", "grease-fire-oak", t0)
    ).toBe(true);
    expect(
      registerBoardLinkSafe(store, "482910", "board-beta", "lost-child-redwood", t0 + 1000)
    ).toBe(false);

    const resolved = resolveAndRefreshBoardLink(store, "482910", t0 + 2000);
    expect(resolved?.boardId).toBe("board-alpha");
  });

  it("enforces sliding window rate limits and resets after expiry", () => {
    const store = new InMemoryBudgetStore();
    const t0 = 1_700_000_000_000;
    const windowMs = 15 * 60 * 1000;

    expect(isRateLimited(store, "auth-fail:ip1", 3, windowMs, t0)).toBe(false);
    expect(checkRateLimit(store, "auth-fail:ip1", 3, windowMs, t0).allowed).toBe(true);
    expect(checkRateLimit(store, "auth-fail:ip1", 3, windowMs, t0 + 1000).allowed).toBe(true);
    expect(checkRateLimit(store, "auth-fail:ip1", 3, windowMs, t0 + 2000)).toMatchObject({
      allowed: true,
      remaining: 0
    });
    expect(isRateLimited(store, "auth-fail:ip1", 3, windowMs, t0 + 3000)).toBe(true);
    expect(checkRateLimit(store, "auth-fail:ip1", 3, windowMs, t0 + 3000).allowed).toBe(
      false
    );

    // Different bucket unaffected
    expect(checkRateLimit(store, "auth-fail:ip2", 3, windowMs, t0 + 3000).allowed).toBe(
      true
    );

    // Resets once window expires
    expect(
      isRateLimited(store, "auth-fail:ip1", 3, windowMs, t0 + windowMs + 1)
    ).toBe(false);
    expect(
      checkRateLimit(store, "auth-fail:ip1", 3, windowMs, t0 + windowMs + 1).allowed
    ).toBe(true);
  });

  it("atomically caps per-IP (10) and global (200) auth attempts and refunds valid auth", async () => {
    const store = new InMemoryBudgetStore();
    const t0 = 1_700_000_000_000;

    // 15 sequential valid auth calls (consume + refund) must stay allowed
    for (let i = 0; i < 15; i++) {
      const permit = consumeAuthAttempt(store, "auth-attempt:ip-valid", t0 + i);
      expect(permit.allowed).toBe(true);
      refundAuthAttempt(store, "auth-attempt:ip-valid", t0 + i);
    }

    const parallelResults = await Promise.all(
      Array.from({ length: 50 }, () =>
        Promise.resolve(consumeAuthAttempt(store, "auth-attempt:ip-race", t0))
      )
    );
    const allowedCount = parallelResults.filter((r) => r.allowed).length;
    expect(allowedCount).toBe(10);

    // Exhaust global bucket (200 total: 10 from ip-race + 19 distinct IPs * 10 = 200)
    for (let ip = 1; ip <= 19; ip++) {
      for (let hit = 0; hit < 10; hit++) {
        expect(
          consumeAuthAttempt(store, `auth-attempt:ip-dist-${ip}`, t0 + hit).allowed
        ).toBe(true);
      }
    }

    // 200 global attempts consumed -> fresh IP must now be locked out globally
    expect(consumeAuthAttempt(store, "auth-attempt:ip-fresh", t0 + 100).allowed).toBe(
      false
    );
  });
});
