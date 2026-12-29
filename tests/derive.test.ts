import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ConfigStatusResponse, SessionSnapshot } from "../src/shared/protocol";
import {
  deriveCaps,
  deriveClock,
  deriveDistress,
  deriveIntake,
  deriveLogRows,
  deriveNextAction,
  derivePhase,
  deriveProtocolOutcome,
  deriveTape,
  deriveUnitKeys,
  formatDebriefMarkdown
} from "../src/client/state/derive";
import configJson from "./fixtures/config.json";
import idleJson from "./fixtures/idle.json";
import activeMonologueJson from "./fixtures/active-monologue.json";
import activeCutJson from "./fixtures/active-cut.json";
import activeHeldJson from "./fixtures/active-held.json";
import activeEnrouteJson from "./fixtures/active-enroute.json";
import pstnActiveJson from "./fixtures/pstn-active.json";
import completedFullJson from "./fixtures/completed-full.json";
import completedPartialJson from "./fixtures/completed-partial.json";

const config = configJson as unknown as ConfigStatusResponse;
const idle = idleJson as unknown as SessionSnapshot;
const activeMonologue = activeMonologueJson as unknown as SessionSnapshot;
const activeCut = activeCutJson as unknown as SessionSnapshot;
const activeHeld = activeHeldJson as unknown as SessionSnapshot;
const activeEnroute = activeEnrouteJson as unknown as SessionSnapshot;
const pstnActive = pstnActiveJson as unknown as SessionSnapshot;
const completedFull = completedFullJson as unknown as SessionSnapshot;
const completedPartial = completedPartialJson as unknown as SessionSnapshot;

describe("pure view-model derivations", () => {
  it("keeps all files in src/client/state free of React and DOM globals", () => {
    const stateDir = join(process.cwd(), "src", "client", "state");
    const files = readdirSync(stateDir).filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const src = readFileSync(join(stateDir, file), "utf8");
      expect(src).not.toMatch(/from\s+["']react["']/);
      expect(src).not.toMatch(/\bwindow\b/);
      expect(src).not.toMatch(/\bdocument\b/);
    }
  });

  it("derives measured splices, estimated tails, and completed tape scale cleanly", () => {
    const tape = deriveTape(activeCut, activeCut.elapsedMs);
    expect(tape.windowMs).toBe(90_000);
    expect(tape.playheadMs).toBe(activeCut.elapsedMs);
    expect(tape.splices.length).toBe(1);
    expect(tape.splices[0]?.atMs).toBe(3400);
    expect(tape.splices[0]?.label).toBe("CUT +3.4s");

    expect(tape.voiceSpans.length).toBe(2);
    expect(tape.voiceSpans[0]?.estimated).toBe(false);
    expect(tape.voiceSpans[1]?.estimated).toBe(true);

    expect(tape.dtmfPips.length).toBe(1);
    expect(tape.dtmfPips[0]?.digit).toBe("1");
    expect(tape.dtmfPips[0]?.unitKind).toBe("FIRE");

    const doneTape = deriveTape(completedFull, completedFull.elapsedMs);
    expect(doneTape.playheadMs).toBeNull();
    expect(doneTape.endMs).toBe(completedFull.elapsedMs);
    expect(doneTape.windowMs).toBeLessThan(90_000);
  });

  it("suggests a line to say, never an instruction that could be read out", () => {
    for (const mode of ["sim", "pstn", "webrtc", "outbound"] as const) {
      for (const scenario of config.scenarios) {
        const snap: SessionSnapshot = structuredClone(activeMonologue);
        snap.mode = mode;
        snap.scenarioId = scenario.id;
        const cutIn = deriveNextAction(snap, config.scenarios, true);
        expect(cutIn?.issue).toBe("cut-in");
        const safetyLine = scenario.quickUtterances.find((u) =>
          u.covers?.includes("safetyDirective")
        );
        expect(safetyLine).toBeDefined();
        expect(cutIn?.primaryUtterance?.id).toBe(safetyLine?.id);
        expect(cutIn?.promptText).toBe(cutIn?.primaryUtterance?.utterance);
        expect(cutIn?.promptText).not.toMatch(/space|monologue/i);
      }
    }
  });

  it("does not present the keypad step as something to say", () => {
    const snap: SessionSnapshot = structuredClone(activeCut);
    snap.facts.safetyDirective.unlocked = true;
    snap.units[0]!.status = "STATION";
    const step = deriveNextAction(snap, config.scenarios, false);
    expect(step?.issue).toBe("dispatch");
    expect(step?.primaryUtterance).toBeNull();
    expect(
      step?.secondaryUtterances.some((u) => u.id === "oak-status")
    ).toBe(true);
  });

  it("follows strict protocol order in deriveNextAction", () => {
    const stepCutIn = deriveNextAction(activeMonologue, config.scenarios, true);
    expect(stepCutIn?.issue).toBe("cut-in");

    const clone: SessionSnapshot = structuredClone(activeMonologue);
    clone.controlTakenAtMs = 3000;
    const stepLocation = deriveNextAction(clone, config.scenarios, false);
    expect(stepLocation?.issue).toBe("location");

    const stepSafety = deriveNextAction(activeCut, config.scenarios, false);
    expect(stepSafety?.issue).toBe("safetyDirective");

    const cloneNeedDispatch: SessionSnapshot = structuredClone(activeCut);
    cloneNeedDispatch.facts.safetyDirective.unlocked = true;
    cloneNeedDispatch.units[0]!.status = "STATION";
    const stepDispatch = deriveNextAction(
      cloneNeedDispatch,
      config.scenarios,
      false
    );
    expect(stepDispatch?.issue).toBe("dispatch");
    expect(stepDispatch?.actionDigit).toBe("1");

    const stepCallback = deriveNextAction(activeEnroute, config.scenarios, false);
    expect(stepCallback?.issue).toBe("callback");

    const cloneNeedHazard: SessionSnapshot = structuredClone(activeEnroute);
    cloneNeedHazard.facts.callback.unlocked = true;
    cloneNeedHazard.facts.hazard.unlocked = false;
    const stepHazard = deriveNextAction(cloneNeedHazard, config.scenarios, false);
    expect(stepHazard?.issue).toBe("hazard");

    const cloneDoneFacts: SessionSnapshot = structuredClone(cloneNeedHazard);
    cloneDoneFacts.facts.hazard.unlocked = true;
    const stepHold = deriveNextAction(cloneDoneFacts, config.scenarios, false);
    expect(stepHold?.issue).toBe("hold-line");
    expect(stepHold?.isCaution).toBe(false);
  });

  it("maps distress thresholds cleanly without invented metrics", () => {
    expect(deriveDistress(88)).toEqual({ label: "High", tone: "danger" });
    expect(deriveDistress(52)).toEqual({ label: "Elevated", tone: "neutral" });
    expect(deriveDistress(30)).toEqual({ label: "Steady", tone: "neutral" });
  });

  it("enforces mode capabilities, single-issue rule, and ALL-key aggregation across fixtures", () => {
    expect(deriveCaps("sim", true)).toEqual({
      manualCutIn: true,
      textInput: true,
      boardDtmf: true,
      pushToTalk: true
    });
    expect(deriveCaps("pstn", true)).toEqual({
      manualCutIn: false,
      textInput: false,
      boardDtmf: false,
      pushToTalk: false
    });
    expect(deriveCaps("webrtc", false)).toEqual({
      manualCutIn: false,
      textInput: false,
      boardDtmf: true,
      pushToTalk: false
    });

    const fixtures = [
      idle,
      activeMonologue,
      activeCut,
      activeHeld,
      activeEnroute,
      pstnActive,
      completedFull,
      completedPartial
    ];

    for (const snap of fixtures) {
      const next = deriveNextAction(snap, config.scenarios, true);
      const activeIssue = next?.isCaution ? next.issue : null;
      const intake = deriveIntake(snap, activeIssue);
      const keys = deriveUnitKeys(snap, activeIssue, config.scenarios);
      const cautionIssues = new Set<string>();
      if (activeIssue && next?.isCaution) cautionIssues.add(activeIssue);
      for (const s of intake) {
        if (s.tone === "caution" && s.issue) cautionIssues.add(s.issue);
      }
      for (const k of keys) {
        if (k.tone === "caution" && k.issue) cautionIssues.add(k.issue);
      }
      expect(cautionIssues.size).toBeLessThanOrEqual(1);
    }

    // Keep ALL on standby when only E-14 is dispatched
    const heldKeys = deriveUnitKeys(activeHeld, "location", config.scenarios);
    expect(heldKeys[0]?.id).toBe("E-14");
    expect(heldKeys[0]?.state).toBe("held");
    expect(heldKeys[0]?.statusLabel).toBe("held");
    expect(heldKeys[3]?.id).toBe("ALL");
    expect(heldKeys[3]?.state).toBe("standby");

    // Format ETA in seconds rather than MM:SS timestamp layout
    const enrouteKeys = deriveUnitKeys(
      activeEnroute,
      "callback",
      config.scenarios
    );
    expect(enrouteKeys[0]?.etaLabel).toMatch(/^\d+s$/);
    expect(enrouteKeys[0]?.statusLabel).toMatch(/^en route · \d+s$/);
  });

  it("surfaces ghost remainders, short intake location, clocks, and markdown exports", () => {
    expect(derivePhase(idle)).toBe("IDLE");
    const idleIntake = deriveIntake(idle, null);
    expect(idleIntake.every((s) => s.value === "" && s.stamp === "")).toBe(true);

    const cutIntake = deriveIntake(activeCut, "safetyDirective");
    expect(cutIntake[0]?.value).toBe("418 Oak St · Apt 4B");

    const cutRows = deriveLogRows(activeCut);
    const interruptedCaller = cutRows.find((r) => r.kind === "turn" && r.interrupted);
    expect(interruptedCaller?.kind).toBe("turn");
    if (interruptedCaller?.kind === "turn") {
      expect(interruptedCaller.splice?.cutOffsetLabel).toBe("CUT +3.4s");
      expect(interruptedCaller.splice?.unspokenText).toContain("pitcher of water");
    }

    const clock = deriveClock(pstnActive, 5000, {
      startedAtMs: pstnActive.startedAtMs,
      snapshotElapsedMs: pstnActive.elapsedMs,
      serverNowMs: pstnActive.serverNowMs ?? null,
      capturedPerfMs: 4000,
      lastDisplayMs: pstnActive.elapsedMs
    });
    expect(clock.displayElapsedMs).toBe(pstnActive.elapsedMs + 1000);
    expect(clock.isRemoteSpeaking).toBe(true);

    expect(deriveProtocolOutcome(completedFull.debrief).statusLabel).toBe(
      "Protocol met"
    );
    expect(deriveProtocolOutcome(completedPartial.debrief).statusLabel).not.toBe(
      "Protocol met"
    );

    const md = formatDebriefMarkdown(completedFull);
    expect(md).toContain("100/100 (Protocol met)");
    expect(md).toContain("[CUT +3.4s]");
    expect(md).toContain("Unspoken remainder:");
  });
});
