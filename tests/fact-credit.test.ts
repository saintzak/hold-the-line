import { describe, expect, it } from "vitest";
import type {
  FactKey,
  ScenarioId,
  SessionSnapshot
} from "../src/shared/protocol";
import { extractDispatcherIntent } from "../src/worker/intent-extractor";
import {
  appendCallerToken,
  applyAiFactUnlocks,
  applyDispatcherPrompt,
  computeDebrief,
  createInitialState,
  finalizeCallerTurn,
  startSession
} from "../src/worker/scenario-engine";
import { getScenario } from "../src/worker/scenarios";

const T0 = 1_700_000_000_000;
const KITCHEN: ScenarioId = "grease-fire-oak";
const BRIDGE: ScenarioId = "bridge-collision-harbor";
const PARK: ScenarioId = "lost-child-redwood";

function start(scenarioId: ScenarioId): SessionSnapshot {
  return startSession(
    createInitialState("credit-board", "123456", scenarioId, "sim", T0),
    "sim",
    T0
  ).state;
}

/** One exchange: the dispatcher speaks, the model tags facts, the caller answers. */
function exchange(
  state: SessionSnapshot,
  dispatcher: string,
  atMs: number,
  tags: FactKey[] = [],
  callerReply = "Okay, please hurry!"
): SessionSnapshot {
  const { state: asked, plan } = applyDispatcherPrompt(
    state,
    dispatcher,
    T0 + atMs
  );
  if (!plan) throw new Error("Expected a caller turn");
  const tagged = applyAiFactUnlocks(asked, tags, dispatcher, T0 + atMs + 700);
  const spoken = appendCallerToken(tagged, plan.turnId, callerReply, true);
  return finalizeCallerTurn(spoken, plan.turnId);
}

function callbackItem(state: SessionSnapshot) {
  const item = computeDebrief(state).items.find(
    (entry) => entry.id === "callback-hazard"
  );
  if (!item) throw new Error("Missing callback item");
  return item;
}

describe("facts are credited only for what the dispatcher said", () => {
  it("gives no callback credit when the caller volunteers the number", () => {
    const state = exchange(
      start(KITCHEN),
      "What is your exact street address and apartment?",
      9_000,
      ["callback"],
      "418 Oak Street, Apartment 4B. You can call me back at 555-0148."
    );
    expect(state.facts.location.unlocked).toBe(true);
    expect(state.facts.callback.unlocked).toBe(false);
    expect(callbackItem(state).score).toBe(0);
  });

  it.each<[ScenarioId, FactKey, string]>([
    [KITCHEN, "callback", "What apartment number are you in?"],
    [KITCHEN, "callback", "Stay on the phone with me."],
    [KITCHEN, "callback", "We already have your number on file."],
    [KITCHEN, "callback", "If we get cut off I will call you back."],
    [KITCHEN, "callback", "Put the phone down and get out."],
    [KITCHEN, "location", "Turn the burner off and get out of the apartment."],
    [KITCHEN, "location", "Is anyone else in the apartment with you?"],
    [KITCHEN, "location", "What is your callback number?"],
    [KITCHEN, "hazard", "What is your exact street address?"],
    [KITCHEN, "hazard", "Engine 14 is on the way."],
    [KITCHEN, "safetyDirective", "What is your exact street address?"],
    [KITCHEN, "safetyDirective", "Throw the water on the pan right now!"],
    [KITCHEN, "safetyDirective", "Stay on the line with me, Devon."],
    [BRIDGE, "safetyDirective", "Do you see any hazards on the bridge?"],
    [BRIDGE, "location", "Is anyone injured?"],
    [PARK, "safetyDirective", "Are you standing by the kiosk?"],
    [PARK, "safetyDirective", "Stay calm, help is coming."],
    [PARK, "hazard", "What is your callback number?"]
  ])("%s ignores a %s tag for: %s", (scenarioId, key, text) => {
    const state = exchange(start(scenarioId), text, 9_000, [key]);
    expect(state.facts[key].unlocked).toBe(false);
  });

  it.each<[ScenarioId, FactKey, string]>([
    [KITCHEN, "callback", "How can I call you if we drop?"],
    [KITCHEN, "callback", "What is a good number for you?"],
    [KITCHEN, "location", "What building are you in?"],
    [KITCHEN, "location", "How does the crew find you?"],
    [KITCHEN, "hazard", "Are the cabinets burning too?"],
    [KITCHEN, "hazard", "Stay on the phone and tell me what you see."],
    [KITCHEN, "safetyDirective", "Drop that pitcher."],
    [KITCHEN, "safetyDirective", "Kill the heat under it."],
    [BRIDGE, "safetyDirective", "Sit tight inside the car for me."],
    [BRIDGE, "location", "Which mile marker is closest to you?"],
    [PARK, "safetyDirective", "Do not go looking for him."],
    [PARK, "safetyDirective", "Wait for the officer by the entrance."],
    [PARK, "hazard", "What color are his clothes?"],
    [PARK, "hazard", "Tell me about Leo."]
  ])("%s accepts a %s tag for natural wording: %s", (scenarioId, key, text) => {
    const state = exchange(start(scenarioId), text, 9_000, [key]);
    expect(state.facts[key].unlocked).toBe(true);
    expect(state.facts[key].evidenceQuote).toBe(text);
  });

  it.each([
    "The phone number, please.",
    "The phone number",
    "Your phone number, please!",
    "Call back, please.",
    "I have to get your phone number.",
    "I'll need your callback number.",
    "What number can I call back on?"
  ])("counts a callback request without help from the model: %s", (text) => {
    const res = extractDispatcherIntent(text, getScenario(KITCHEN));
    expect(res.intents).toContain("ASK_CALLBACK");
  });

  it("counts a slightly misheard address request", () => {
    const res = extractDispatcherIntent("The location, please.", getScenario(KITCHEN));
    expect(res.intents).toContain("ASK_LOCATION");
  });

  it.each([
    "We have your number on file.",
    "If we get cut off, I will call back.",
    "Call back when the fire is out."
  ])("does not read a statement as a callback request: %s", (text) => {
    const res = extractDispatcherIntent(text, getScenario(KITCHEN));
    expect(res.intents).not.toContain("ASK_CALLBACK");
  });
});

describe("a fact the caller already volunteered", () => {
  const volunteered = (scenarioId: ScenarioId, reply: string) =>
    exchange(start(scenarioId), "Talk to me.", 9_000, ["callback", "location"], reply);

  it.each([
    "What is your callback number?",
    "Is that number correct?",
    "So that is 555-0148, right?",
    "I have your number as five five five, zero one four eight."
  ])("earns callback credit once the dispatcher asks or confirms: %s", (text) => {
    const before = volunteered(KITCHEN, "Call me back at 555-0148, please!");
    expect(before.facts.callback.unlocked).toBe(false);
    const after = exchange(before, text, 20_000);
    expect(after.facts.callback.unlockedAtMs).toBe(20_000);
    expect(callbackItem(after)).toMatchObject({
      score: 20,
      evidence: `Callback 555-0148 verified via "${text}"`
    });
  });

  it.each<[ScenarioId, string, string]>([
    [KITCHEN, "I am at 418 Oak Street, Apartment 4B!", "418 Oak Street, correct?"],
    [BRIDGE, "Northbound Harbor Bridge, Milepost 6!", "Copy, Harbor Bridge at milepost six."],
    [PARK, "Redwood Park, East Boathouse Trail!", "Boathouse Trail, got it."]
  ])("%s earns the address when it is read back", (scenarioId, reply, text) => {
    const before = volunteered(scenarioId, reply);
    expect(before.facts.location.unlocked).toBe(false);
    const after = exchange(before, text, 20_000);
    expect(after.facts.location.evidenceQuote).toBe(text);
  });

  it("does not credit a guess the caller never said", () => {
    const state = exchange(start(KITCHEN), "Is it 555-0148?", 9_000);
    expect(state.facts.callback.unlocked).toBe(false);
  });
});
