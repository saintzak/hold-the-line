import { describe, expect, it } from "vitest";
import type { ScenarioId } from "../src/shared/protocol";
import { normalizeForSpeech } from "../src/worker/llm-gateway";
import {
  IDLE_HANGUP_MS,
  MAX_CALL_DURATION_MS,
  SILENCE_PRESSURE_MS,
  applyDispatcherPrompt,
  applyDtmf,
  applyInterrupt,
  applyTick,
  createInitialState,
  startSession
} from "../src/worker/scenario-engine";

function runScriptedShift(scenarioId: ScenarioId, primaryDigit: string) {
  const t0 = 1_700_000_000_000;
  let state = createInitialState("TEST", scenarioId, "sim", t0);
  const started = startSession(state, "sim", t0);
  state = started.state;

  // Barge in cleanly at 2.15s with verbatim utteranceUntilInterrupt
  state = applyInterrupt(state, "There's smoke every—", 2150, t0 + 2150);

  // Ask location + issue scenario safety directive + confirm callback
  const p1 = applyDispatcherPrompt(
    state,
    scenarioId === "grease-fire-oak"
      ? "Stop! What is your address? Do not throw water on grease, cover it with a lid and turn off the burner!"
      : scenarioId === "bridge-collision-harbor"
        ? "Hold on—what bridge and milepost are you at? Keep your seatbelt buckled, stay inside the car with hazards on!"
        : "Listen—what trailhead are you at? Do not leave the boathouse sign, stay put so officers find you!",
    t0 + 4500
  );
  state = p1.state;

  const p2 = applyDispatcherPrompt(
    state,
    "Confirm your callback phone number and tell me who or what is involved.",
    t0 + 7000
  );
  state = p2.state;

  state = applyDtmf(state, primaryDigit, t0 + 8000);

  // Advance clock second by second until primary unit arrives
  let now = t0 + 9000;
  for (let sec = 0; sec < 25; sec++) {
    const tick = applyTick(state, now);
    state = tick.state;
    if (tick.completed) break;
    now += 1000;
  }

  return state;
}

describe("Scenario engine determinism, barge-in & timeouts", () => {
  it("truncates active caller turn verbatim on interrupt and records control timestamp", () => {
    const t0 = 1_700_000_000_000;
    const base = createInitialState("ABCD", "grease-fire-oak", "sim", t0);
    const { state: active } = startSession(base, "sim", t0);

    const interrupted = applyInterrupt(
      active,
      "There's smoke every—",
      2150,
      t0 + 2150
    );

    const callerTurn = interrupted.transcript[0];
    expect(callerTurn?.speaker).toBe("caller");
    expect(callerTurn?.text).toBe("There's smoke every—");
    expect(callerTurn?.interrupted).toBe(true);
    expect(callerTurn?.interruptedAfterMs).toBe(2150);
    expect(interrupted.controlTakenAtMs).toBe(2150);
    expect(interrupted.interruptCount).toBe(1);
    expect(interrupted.activeCallerTurnId).toBeNull();
  });

  it("produces identical Grade S debrief JSON across 10 deterministic golden runs", () => {
    const results = Array.from({ length: 10 }, () =>
      runScriptedShift("grease-fire-oak", "1")
    );
    const firstDebrief = JSON.stringify(results[0]?.debrief);

    expect(results[0]?.status).toBe("COMPLETED");
    expect(results[0]?.completionReason).toBe("UNITS_ON_SCENE");
    expect(results[0]?.debrief?.totalScore).toBe(100);
    expect(results[0]?.debrief?.grade).toBe("S");
    expect(results[0]?.debrief?.items.length).toBe(5);
    for (const item of results[0]?.debrief?.items ?? []) {
      expect(item.evidence.length).toBeGreaterThan(8);
      expect(item.timestampLabel).toMatch(/^\d{2}:\d{2}$/);
    }
    for (const run of results) {
      expect(JSON.stringify(run.debrief)).toBe(firstDebrief);
    }
  });

  it("completes all 3 scenarios end-to-end with unit arrival", () => {
    const oak = runScriptedShift("grease-fire-oak", "1");
    const bridge = runScriptedShift("bridge-collision-harbor", "3");
    const redwood = runScriptedShift("lost-child-redwood", "3");

    expect(oak.debrief?.totalScore).toBe(100);
    expect(bridge.debrief?.totalScore).toBe(100);
    expect(redwood.debrief?.totalScore).toBe(100);
  });

  it("emits silence pressure at 9s and closes idle line at 25s", () => {
    const t0 = 1_700_000_000_000;
    const base = createInitialState("IDLE", "grease-fire-oak", "sim", t0);
    let state = startSession(base, "sim", t0).state;
    state = applyInterrupt(state, "Oh god please—", 1200, t0 + 1200);

    const silenceTick = applyTick(state, t0 + 1200 + SILENCE_PRESSURE_MS);
    expect(silenceTick.unpromptedSpeech?.text.length).toBeGreaterThan(10);
    expect(silenceTick.state.silencePromptsSent).toBe(1);
    expect(silenceTick.completed).toBe(false);

    const hangupTick = applyTick(
      silenceTick.state,
      t0 + 1200 + IDLE_HANGUP_MS
    );
    expect(hangupTick.completed).toBe(true);
    expect(hangupTick.state.status).toBe("COMPLETED");
    expect(hangupTick.state.completionReason).toBe("IDLE_TIMEOUT");
  });

  it("enforces hard 5-minute call cap", () => {
    const t0 = 1_700_000_000_000;
    const base = createInitialState("CAP1", "grease-fire-oak", "sim", t0);
    const state = startSession(base, "sim", t0).state;

    const capped = applyTick(state, t0 + MAX_CALL_DURATION_MS);
    expect(capped.completed).toBe(true);
    expect(capped.state.completionReason).toBe("MAX_DURATION");
  });

  it("normalizes phone numbers cleanly for speech synthesis", () => {
    expect(normalizeForSpeech("Call me back at 555-0148 right now!")).toBe(
      "Call me back at 555, 0148 right now!"
    );
  });
});
