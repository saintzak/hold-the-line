import { describe, expect, it } from "vitest";
import {
  MAX_CALLS_PER_CALLER_WINDOW,
  MAX_CONCURRENT_LIVE_CALLS,
  MAX_DAILY_LIVE_SECONDS,
  evaluateAndAcquireLiveCall,
  getUtcDayKey,
  registerBoardLinkSafe,
  releaseLiveCallLease,
  resolveAndRefreshBoardLink,
  type ActiveCallLease,
  type BudgetStore,
  type LinkCodeRecord,
  type QuotaRow
} from "../src/worker/budget-logic";

class InMemoryBudgetStore implements BudgetStore {
  private readonly activeCalls = new Map<string, ActiveCallLease>();
  private readonly dailySeconds = new Map<string, number>();
  private readonly callerQuotas = new Map<string, QuotaRow>();
  private readonly destQuotas = new Map<string, QuotaRow>();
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

  it("refuses 7th call from the same hashed caller, low balance, and exhausted daily minutes", () => {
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

    const seventh = evaluateAndAcquireLiveCall(store, {
      leaseId: "CALL_7",
      channel: "pstn",
      callerHash: "repeat-caller",
      balanceOk: true,
      killSwitchActive: false,
      nowMs: t0 + 100_000
    });
    expect(seventh.allowed).toBe(false);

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
});
