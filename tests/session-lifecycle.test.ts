import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown
    ) {}
  }
}));

import type { SessionSnapshot } from "../src/shared/protocol";
import { BudgetGuardDO } from "../src/worker/budget-guard-do";
import { CallSessionDO } from "../src/worker/call-session-do";
import { resetProviderCooldowns } from "../src/worker/llm-gateway";
import { FakeSocket, createFakeContext } from "./helpers/fake-durable-object";

const HOUR_MS = 60 * 60 * 1000;
const BOARD_ID = "board-1234567890abcdef";

async function startAnsweredCall(env: Record<string, string> = {}) {
  const relay = new FakeSocket(["relay", "mode:webrtc"]);
  const fake = createFakeContext([relay]);
  const session = new CallSessionDO(fake.ctx as never, env as never);
  const deliver = (message: object) =>
    session.webSocketMessage(relay as never, JSON.stringify(message));
  const say = (voicePrompt: string) =>
    deliver({ type: "prompt", voicePrompt, last: true });
  const interrupt = (utteranceUntilInterrupt: string, durationUntilInterruptMs: number) =>
    deliver({ type: "interrupt", utteranceUntilInterrupt, durationUntilInterruptMs });

  await session.initSession(BOARD_ID, "123456", "grease-fire-oak", "webrtc");
  await deliver({ type: "setup", customParameters: { boardId: BOARD_ID } });
  await say("911, what is your emergency?");
  await fake.settle();
  await interrupt("Oh god please help me", 2400);

  return {
    fake,
    relay,
    session,
    say,
    interrupt,
    snapshot: () => session.getSnapshot(BOARD_ID)
  };
}

function linesBy(
  speaker: "dispatcher" | "caller",
  snapshot: SessionSnapshot
): string[] {
  return snapshot.transcript
    .filter((entry) => entry.speaker === speaker)
    .map((entry) => entry.text);
}

describe("live session turn-taking and data retention", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    resetProviderCooldowns();
    vi.stubGlobal("WebSocketRequestResponsePair", class {});
    globalThis.fetch = ((_input: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError"))
        );
      })) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    resetProviderCooldowns();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("joins sentence fragments that arrive before the caller answers", async () => {
    const call = await startAnsweredCall({ GEMINI_API_KEY: "test-gemini" });
    const before = await call.snapshot();
    const dispatcherBefore = linesBy("dispatcher", before).length;
    const callerBefore = linesBy("caller", before).length;

    await call.say("Turn the burner off.");
    await call.say("Slide a metal lid over the pan.");
    await call.say("And step back.");

    const after = await call.snapshot();
    expect(linesBy("dispatcher", after).slice(dispatcherBefore)).toEqual([
      "Turn the burner off. Slide a metal lid over the pan. And step back."
    ]);
    expect(linesBy("caller", after).length).toBeLessThanOrEqual(callerBefore + 1);
    await call.interrupt("", 0);
    await call.fake.settle();
  });

  it("repeats a fact the dispatcher never got to hear", async () => {
    const call = await startAnsweredCall();
    await call.say("What is your exact address?");
    await call.fake.settle();
    const interruptsBefore = (await call.snapshot()).interruptCount;
    await call.interrupt("", 0);
    expect((await call.snapshot()).interruptCount).toBe(interruptsBefore);

    call.relay.sent.length = 0;
    await call.say("And the apartment number?");
    await call.fake.settle();
    const spoken = call.relay.sent
      .map((raw) => (JSON.parse(raw) as { token?: string }).token ?? "")
      .join("");
    expect(spoken).toContain("418 Oak Street, Apartment 4B");
    expect(linesBy("dispatcher", await call.snapshot()).at(-1)).toBe(
      "What is your exact address? And the apartment number?"
    );
  });

  it("leaves instantly spoken facts out of the AI response time", async () => {
    const call = await startAnsweredCall({ GEMINI_API_KEY: "test-gemini" });
    const before = (await call.snapshot()).turnLatenciesMs?.length ?? 0;
    await call.say("What is your exact address?");
    await call.fake.settle();
    expect(linesBy("caller", await call.snapshot()).at(-1)).toContain("418 Oak Street");
    expect((await call.snapshot()).turnLatenciesMs).toHaveLength(before);

    await call.say("Turn the burner off and step back.");
    await call.fake.settle();
    expect((await call.snapshot()).turnLatenciesMs).toHaveLength(before + 1);
  });

  it("keeps turns separate once the caller has been heard", async () => {
    const call = await startAnsweredCall();
    await call.say("What is your exact address?");
    await call.fake.settle();
    await call.interrupt("418 Oak Street", 900);
    await call.say("Confirm your callback number.");
    await call.fake.settle();
    expect(linesBy("dispatcher", await call.snapshot()).slice(-2)).toEqual([
      "What is your exact address?",
      "Confirm your callback number."
    ]);
  });

  it("gives the dispatcher time to finish a greeting before the caller starts", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const connectedAtMs = Date.UTC(2027, 0, 5, 12);
    vi.setSystemTime(connectedAtMs);
    const relay = new FakeSocket(["relay", "mode:pstn"]);
    const fake = createFakeContext([relay]);
    const session = new CallSessionDO(fake.ctx as never, {} as never);
    await session.initSession(BOARD_ID, "123456", "grease-fire-oak", "pstn");
    await session.webSocketMessage(
      relay as never,
      JSON.stringify({ type: "setup", customParameters: { boardId: BOARD_ID } })
    );

    vi.setSystemTime(connectedAtMs + 4_000);
    await session.alarm();
    await fake.settle();
    expect(relay.sent).toEqual([]);

    vi.setSystemTime(connectedAtMs + 5_000);
    await session.alarm();
    await fake.settle();
    expect(relay.sent.join("")).toContain("Oh god");
  });

  async function connectPhone(env: object = {}, leaseId?: string) {
    const relay = new FakeSocket(["relay", "mode:pstn"]);
    const fake = createFakeContext([relay]);
    const session = new CallSessionDO(fake.ctx as never, env as never);
    const deliver = async (message: object) => {
      await session.webSocketMessage(relay as never, JSON.stringify(message));
      await fake.settle();
    };
    await session.initSession(BOARD_ID, "123456", "grease-fire-oak", "pstn");
    await deliver({
      type: "setup",
      customParameters: {
        boardId: BOARD_ID,
        origin: "https://hold-the-line.example",
        ...(leaseId ? { leaseId } : {})
      }
    });
    const say = (voicePrompt: string) =>
      deliver({ type: "prompt", voicePrompt, last: true });
    return { relay, fake, session, deliver, say };
  }

  const played = (relay: FakeSocket) =>
    relay.sent
      .map((raw) => JSON.parse(raw) as { type: string; source?: string })
      .filter((message) => message.type === "play")
      .map((message) => message.source);

  it("holds the radio cue until the caller stops talking", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const startedAtMs = Date.UTC(2027, 0, 5, 12);
    vi.setSystemTime(startedAtMs);
    const call = await connectPhone();
    await call.say("911, what is your emergency?");

    vi.setSystemTime(startedAtMs + 3_000);
    await call.deliver({ type: "dtmf", digit: "3" });
    expect((await call.session.getSnapshot(BOARD_ID)).dtmfLog).toHaveLength(1);
    expect(played(call.relay)).toEqual([]);

    await call.deliver({
      type: "interrupt",
      utteranceUntilInterrupt: "Oh god please help me",
      durationUntilInterruptMs: 2_400
    });
    vi.setSystemTime(startedAtMs + 6_000);
    await call.session.alarm();
    expect(played(call.relay)).toEqual([
      "https://hold-the-line.example/audio/radio-dispatch.mp3"
    ]);
  });

  it("keeps the opening line when a greeting arrives in two halves", async () => {
    const call = await connectPhone();
    await call.say("911.");
    await call.deliver({
      type: "interrupt",
      utteranceUntilInterrupt: "",
      durationUntilInterruptMs: 120
    });
    await call.say("What is your emergency?");

    const snapshot = await call.session.getSnapshot(BOARD_ID);
    expect(linesBy("dispatcher", snapshot)).toEqual(["911. What is your emergency?"]);
    expect(linesBy("caller", snapshot)).toHaveLength(1);
    expect(linesBy("caller", snapshot)[0]).toContain("Oh god please help me");
    expect(snapshot.interruptCount).toBe(0);
  });

  it("restarts the opening line when the second half of the greeting talks over its first words", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const startedAtMs = Date.UTC(2027, 0, 5, 12);
    vi.setSystemTime(startedAtMs);
    const call = await connectPhone();
    await call.say("9 1 1.");
    vi.setSystemTime(startedAtMs + 900);
    await call.deliver({
      type: "interrupt",
      utteranceUntilInterrupt: "Oh god",
      durationUntilInterruptMs: 492
    });
    vi.setSystemTime(startedAtMs + 2_238);
    await call.say("What is your emergency?");

    const snapshot = await call.session.getSnapshot(BOARD_ID);
    expect(linesBy("dispatcher", snapshot)).toEqual(["9 1 1. What is your emergency?"]);
    expect(linesBy("caller", snapshot)).toHaveLength(1);
    expect(linesBy("caller", snapshot)[0]).toContain("pitcher of water");
    expect(snapshot.interruptCount).toBe(0);
  });

  it("still scores a barge-in once the opening line is under way", async () => {
    const call = await connectPhone();
    await call.say("911, what is your emergency?");
    await call.deliver({
      type: "interrupt",
      utteranceUntilInterrupt: "Oh god please help me the whole stove",
      durationUntilInterruptMs: 2_400
    });
    const snapshot = await call.session.getSnapshot(BOARD_ID);
    expect(snapshot.interruptCount).toBe(1);
    expect(linesBy("caller", snapshot)).toEqual(["Oh god please help me the whole stove"]);
  });

  it("does not count talking over an unheard check-in line as a barge-in", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const startedAtMs = Date.UTC(2027, 0, 5, 12);
    vi.setSystemTime(startedAtMs);
    const call = await connectPhone();
    await call.say("911, what is your emergency?");
    await call.say("Turn the burner off and slide a metal lid over the pan.");
    const before = await call.session.getSnapshot(BOARD_ID);
    vi.setSystemTime(startedAtMs + 24_000);
    await call.session.alarm();
    const nudged = await call.session.getSnapshot(BOARD_ID);
    expect(linesBy("caller", nudged)).toHaveLength(linesBy("caller", before).length + 1);

    await call.deliver({
      type: "interrupt",
      utteranceUntilInterrupt: "",
      durationUntilInterruptMs: 0
    });
    await call.say("Confirm your callback phone number.");
    const snapshot = await call.session.getSnapshot(BOARD_ID);
    expect(snapshot.interruptCount).toBe(0);
    expect(linesBy("dispatcher", snapshot).at(-1)).toBe("Confirm your callback phone number.");
    expect(linesBy("caller", snapshot)).not.toContain(linesBy("caller", nudged).at(-1));
  });

  it("keeps a reply the dispatcher heard in full when the next question starts later", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const startedAtMs = Date.UTC(2027, 0, 5, 12);
    vi.setSystemTime(startedAtMs);
    const call = await connectPhone();
    await call.say("911, what is your emergency?");
    vi.setSystemTime(startedAtMs + 14_000);
    await call.say("What is your exact street address and apartment?");
    vi.setSystemTime(startedAtMs + 24_700);
    await call.deliver({
      type: "interrupt",
      utteranceUntilInterrupt: "",
      durationUntilInterruptMs: 0
    });
    await call.say("Confirm your callback phone number.");

    const snapshot = await call.session.getSnapshot(BOARD_ID);
    expect(linesBy("dispatcher", snapshot).slice(1)).toEqual([
      "What is your exact street address and apartment?",
      "Confirm your callback phone number."
    ]);
    const replies = linesBy("caller", snapshot);
    expect(replies).toHaveLength(3);
    expect(replies[1]).toContain("418 Oak Street");
    expect(snapshot.interruptCount).toBe(0);
  });

  it.each([
    ["an interruption", { type: "interrupt", utteranceUntilInterrupt: "", durationUntilInterruptMs: 0 }],
    ["a speaker event", { type: "info", name: "clientSpeaking", value: "on" }]
  ])("does not end the call over a dispatcher who is mid-sentence, after %s", async (_label, signal) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const startedAtMs = Date.UTC(2027, 0, 5, 12);
    vi.setSystemTime(startedAtMs);
    const call = await connectPhone();
    await call.say("911, what is your emergency?");
    await call.say("What is your exact address?");
    await call.deliver({ type: "dtmf", digit: "1" });
    const unit = async () =>
      (await call.session.getSnapshot(BOARD_ID)).units.find((u) => u.id === "E-14");
    let nowMs = startedAtMs;
    const tick = async () => {
      nowMs += 1_000;
      vi.setSystemTime(nowMs);
      await call.session.alarm();
    };
    // A question here keeps the caller from filling the silence near the arrival.
    while (nowMs < startedAtMs + 9_000) await tick();
    await call.say("Confirm your callback phone number.");
    while (nowMs < startedAtMs + 17_000) await tick();
    expect((await unit())?.status).toBe("EN_ROUTE");
    await call.deliver(signal);
    await tick();
    await tick();
    expect((await unit())?.status).toBe("ON_SCENE");
    expect((await call.session.getSnapshot(BOARD_ID)).status).toBe("ACTIVE");

    await call.say("Which floor are you on?");
    for (let i = 0; i < 9; i += 1) await tick();
    expect((await call.session.getSnapshot(BOARD_ID)).status).toBe("COMPLETED");
  });

  it("plays a waiting siren ahead of the closing line", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const startedAtMs = Date.UTC(2027, 0, 5, 12);
    vi.setSystemTime(startedAtMs);
    const call = await connectPhone();
    await call.say("911, what is your emergency?");
    await call.say("What is your exact address?");
    await call.deliver({ type: "dtmf", digit: "1" });
    let second = 1;
    const tickUntil = async (done: () => Promise<boolean>) => {
      while (!(await done()) && second < 90) {
        vi.setSystemTime(startedAtMs + second * 1_000);
        await call.session.alarm();
        second += 1;
      }
    };
    await tickUntil(async () => {
      const unit = (await call.session.getSnapshot(BOARD_ID)).units.find((u) => u.id === "E-14");
      return (unit?.etaSeconds ?? 99) <= 7;
    });
    await call.say("Confirm your callback phone number.");
    await tickUntil(
      async () => (await call.session.getSnapshot(BOARD_ID)).status === "COMPLETED"
    );

    const sent = call.relay.sent.map(
      (raw) => JSON.parse(raw) as { type: string; source?: string; token?: string }
    );
    const siren = sent.findIndex((message) => message.source?.endsWith("siren-approach.mp3"));
    const closing = sent.findIndex((message) => message.token?.includes("fire truck"));
    expect(siren).toBeGreaterThan(-1);
    expect(closing).toBeGreaterThan(siren);
  });

  it("answers a real question that follows the greeting instead of replaying the opening", async () => {
    const call = await connectPhone();
    await call.say("911.");
    await call.deliver({
      type: "interrupt",
      utteranceUntilInterrupt: "",
      durationUntilInterruptMs: 0
    });
    await call.say("What is your exact address?");
    const snapshot = await call.session.getSnapshot(BOARD_ID);
    expect(snapshot.facts.location.unlocked).toBe(true);
    expect(linesBy("caller", snapshot).at(-1)).toContain("418 Oak Street");
  });

  it("keeps the review when a call tick fires while a hang-up is still closing", async () => {
    let finishRelease = () => {};
    const guard = {
      releaseLiveCall: () =>
        new Promise<void>((resolve) => {
          finishRelease = resolve;
        })
    };
    const call = await connectPhone(
      { BUDGET_GUARD_DO: { getByName: () => guard } },
      "lease-1"
    );
    const closing = call.session.webSocketClose(call.relay as never, 1000, "hangup");
    await call.session.alarm();
    finishRelease();
    await closing;
    const snapshot = await call.session.getSnapshot(BOARD_ID);
    expect(snapshot.status).toBe("COMPLETED");
    expect(snapshot.debrief).not.toBeNull();
    expect(call.fake.count("session_state")).toBe(1);
    expect(call.fake.alarmAtMs).toBeGreaterThan(Date.now() + 23 * HOUR_MS);
  });

  it("never lets keypad tones override speech-only barge-in", async () => {
    const call = await startAnsweredCall();
    await call.say("Turn the burner off and step back.");
    await call.fake.settle();
    const sent = call.relay.sent.map(
      (raw) => JSON.parse(raw) as { type: string; interruptible?: boolean }
    );
    expect(sent.filter((message) => message.type === "text").length).toBeGreaterThan(2);
    expect(sent.filter((message) => message.interruptible === true)).toEqual([]);
  });

  it("restores the space between sentences in a cut-off reply", async () => {
    const call = await startAnsweredCall();
    await call.say("Turn the burner off and step back.");
    await call.fake.settle();
    await call.interrupt("Burner is off.Flames stopped", 5304);
    expect(linesBy("caller", await call.snapshot()).at(-1)).toBe(
      "Burner is off. Flames stopped"
    );
  });

  it("deletes the transcript and session metadata 24 hours after the call ends", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2027, 0, 5, 12));
    const call = await startAnsweredCall();
    await call.say("What is your exact address?");
    await call.fake.settle();
    const endedAtMs = Date.now();
    await call.session.webSocketClose(call.relay as never, 1000, "hangup");

    expect((await call.snapshot()).status).toBe("COMPLETED");
    expect(call.fake.count("session_state")).toBe(1);
    expect(call.fake.alarmAtMs).toBe(endedAtMs + 24 * HOUR_MS);

    vi.setSystemTime(endedAtMs + 24 * HOUR_MS);
    await call.session.alarm();
    expect(call.fake.count("session_state")).toBe(0);
    expect(call.fake.count("session_meta")).toBe(0);
    const response = await call.session.fetch(
      new Request(`https://hold-the-line.example/api/session?boardId=${BOARD_ID}`)
    );
    expect(response.status).toBe(404);
  });

  it("deletes hashed caller quotas once their 24-hour window has passed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2027, 0, 5, 12));
    const fake = createFakeContext();
    const guard = new BudgetGuardDO(fake.ctx as never, {} as never);
    const permit = await guard.checkAndAcquireLiveCall({
      leaseId: "lease-1",
      channel: "pstn",
      callerHash: "hashed-caller"
    });
    expect(permit.allowed).toBe(true);

    vi.setSystemTime(Date.now() + 23 * HOUR_MS);
    await guard.purgeExpiredRecords();
    expect(fake.count("caller_quotas")).toBe(1);

    vi.setSystemTime(Date.now() + HOUR_MS);
    await guard.purgeExpiredRecords();
    expect(fake.count("caller_quotas")).toBe(0);
  });
});
