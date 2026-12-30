import { describe, expect, it } from "vitest";
import type { FactKey } from "../src/shared/protocol";
import { extractDispatcherIntent } from "../src/worker/intent-extractor";
import {
  createRevealTagParser,
  formatPhoneDigitsForSpeech
} from "../src/worker/llm-gateway";
import {
  applyAiFactUnlocks,
  applyDtmf,
  applyTick,
  createInitialState,
  startSession
} from "../src/worker/scenario-engine";
import { getScenario } from "../src/worker/scenarios";

type ExpectedKey =
  | "ASK_LOCATION"
  | "SAFETY_DIRECTIVE"
  | "ASK_CALLBACK"
  | "ASK_HAZARD";

const POSITIVE_CORPUS: Array<{
  scenarioId:
    | "grease-fire-oak"
    | "bridge-collision-harbor"
    | "lost-child-redwood";
  text: string;
  expected: ExpectedKey;
}> = [
  // Kitchen fire: location (10)
  { scenarioId: "grease-fire-oak", text: "What is your exact street address?", expected: "ASK_LOCATION" },
  { scenarioId: "grease-fire-oak", text: "I need your address.", expected: "ASK_LOCATION" },
  { scenarioId: "grease-fire-oak", text: "Where are you calling from right now?", expected: "ASK_LOCATION" },
  { scenarioId: "grease-fire-oak", text: "Give me your address and apartment number.", expected: "ASK_LOCATION" },
  { scenarioId: "grease-fire-oak", text: "Address please", expected: "ASK_LOCATION" },
  { scenarioId: "grease-fire-oak", text: "Tell me where you live.", expected: "ASK_LOCATION" },
  { scenarioId: "grease-fire-oak", text: "We need to confirm your street address.", expected: "ASK_LOCATION" },
  { scenarioId: "grease-fire-oak", text: "Which apartment are you in?", expected: "ASK_LOCATION" },
  { scenarioId: "grease-fire-oak", text: "Can you spell the street name and apt?", expected: "ASK_LOCATION" },
  { scenarioId: "grease-fire-oak", text: "Exact location please.", expected: "ASK_LOCATION" },

  // Kitchen fire: safety (10)
  { scenarioId: "grease-fire-oak", text: "Do not pour water on grease!", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "grease-fire-oak", text: "Never throw water on oil.", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "grease-fire-oak", text: "Put a metal lid over the pan.", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "grease-fire-oak", text: "Turn off the burner right now.", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "grease-fire-oak", text: "Use baking soda to smother it.", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "grease-fire-oak", text: "Get out of the apartment right now.", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "grease-fire-oak", text: "Leave the kitchen and close the door.", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "grease-fire-oak", text: "Shut the door behind you and evacuate.", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "grease-fire-oak", text: "Keep the water away from the stove.", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "grease-fire-oak", text: "Step back from the skillet.", expected: "SAFETY_DIRECTIVE" },

  // Kitchen fire: callback + hazard (8)
  { scenarioId: "grease-fire-oak", text: "What is your callback number?", expected: "ASK_CALLBACK" },
  { scenarioId: "grease-fire-oak", text: "Confirm the best phone number to reach you.", expected: "ASK_CALLBACK" },
  { scenarioId: "grease-fire-oak", text: "I need your contact number.", expected: "ASK_CALLBACK" },
  { scenarioId: "grease-fire-oak", text: "Give me your cell number.", expected: "ASK_CALLBACK" },
  { scenarioId: "grease-fire-oak", text: "What is burning on the stove?", expected: "ASK_HAZARD" },
  { scenarioId: "grease-fire-oak", text: "Is anyone else inside the apartment?", expected: "ASK_HAZARD" },
  { scenarioId: "grease-fire-oak", text: "Are you hurt or burned?", expected: "ASK_HAZARD" },
  { scenarioId: "grease-fire-oak", text: "Describe the flames and smoke.", expected: "ASK_HAZARD" },

  // Bridge crash: location (10)
  { scenarioId: "bridge-collision-harbor", text: "Which bridge and milepost are you at?", expected: "ASK_LOCATION" },
  { scenarioId: "bridge-collision-harbor", text: "I need your exact location on the bridge.", expected: "ASK_LOCATION" },
  { scenarioId: "bridge-collision-harbor", text: "Where are you stopped?", expected: "ASK_LOCATION" },
  { scenarioId: "bridge-collision-harbor", text: "Tell me which direction you are facing.", expected: "ASK_LOCATION" },
  { scenarioId: "bridge-collision-harbor", text: "Confirm your nearest milepost marker.", expected: "ASK_LOCATION" },
  { scenarioId: "bridge-collision-harbor", text: "Where is this crash?", expected: "ASK_LOCATION" },
  { scenarioId: "bridge-collision-harbor", text: "Location please.", expected: "ASK_LOCATION" },
  { scenarioId: "bridge-collision-harbor", text: "What bridge deck are you on?", expected: "ASK_LOCATION" },
  { scenarioId: "bridge-collision-harbor", text: "Milepost please.", expected: "ASK_LOCATION" },
  { scenarioId: "bridge-collision-harbor", text: "We need to get your exact address or milepost.", expected: "ASK_LOCATION" },

  // Bridge crash: safety (10)
  { scenarioId: "bridge-collision-harbor", text: "Stay in your car!", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "bridge-collision-harbor", text: "Stay in the vehicle right now.", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "bridge-collision-harbor", text: "Remain inside your sedan.", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "bridge-collision-harbor", text: "Keep your seatbelt buckled.", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "bridge-collision-harbor", text: "Turn on your hazard flashers.", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "bridge-collision-harbor", text: "Do not get out of the car.", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "bridge-collision-harbor", text: "Do not open your door.", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "bridge-collision-harbor", text: "Never unbuckle in traffic.", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "bridge-collision-harbor", text: "Don't step out into the lane.", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "bridge-collision-harbor", text: "Keep your seat belt on and stay put inside.", expected: "SAFETY_DIRECTIVE" },

  // Bridge crash: callback + hazard (8)
  { scenarioId: "bridge-collision-harbor", text: "Give me your callback phone number.", expected: "ASK_CALLBACK" },
  { scenarioId: "bridge-collision-harbor", text: "What number are you calling from?", expected: "ASK_CALLBACK" },
  { scenarioId: "bridge-collision-harbor", text: "Tell me your phone number in case we drop.", expected: "ASK_CALLBACK" },
  { scenarioId: "bridge-collision-harbor", text: "Confirm your digits.", expected: "ASK_CALLBACK" },
  { scenarioId: "bridge-collision-harbor", text: "Is anyone injured?", expected: "ASK_HAZARD" },
  { scenarioId: "bridge-collision-harbor", text: "Did the airbag deploy?", expected: "ASK_HAZARD" },
  { scenarioId: "bridge-collision-harbor", text: "Which lane are you blocking?", expected: "ASK_HAZARD" },
  { scenarioId: "bridge-collision-harbor", text: "Are you bleeding or hurt?", expected: "ASK_HAZARD" },

  // Missing child: location (10)
  { scenarioId: "lost-child-redwood", text: "What park entrance and trailhead are you at?", expected: "ASK_LOCATION" },
  { scenarioId: "lost-child-redwood", text: "I need your exact trailhead location.", expected: "ASK_LOCATION" },
  { scenarioId: "lost-child-redwood", text: "Where are you standing right now?", expected: "ASK_LOCATION" },
  { scenarioId: "lost-child-redwood", text: "Tell me which trail you are on.", expected: "ASK_LOCATION" },
  { scenarioId: "lost-child-redwood", text: "Trailhead please.", expected: "ASK_LOCATION" },
  { scenarioId: "lost-child-redwood", text: "Where is this park entrance?", expected: "ASK_LOCATION" },
  { scenarioId: "lost-child-redwood", text: "Confirm your exact location.", expected: "ASK_LOCATION" },
  { scenarioId: "lost-child-redwood", text: "We need your address or trail name.", expected: "ASK_LOCATION" },
  { scenarioId: "lost-child-redwood", text: "What cross street or entrance is nearest?", expected: "ASK_LOCATION" },
  { scenarioId: "lost-child-redwood", text: "Where you at in the park?", expected: "ASK_LOCATION" },

  // Missing child: safety (10)
  { scenarioId: "lost-child-redwood", text: "Don't move.", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "lost-child-redwood", text: "Do not move from that spot.", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "lost-child-redwood", text: "Stay there!", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "lost-child-redwood", text: "Don't go anywhere.", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "lost-child-redwood", text: "Stay right there by the sign.", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "lost-child-redwood", text: "Hold your position.", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "lost-child-redwood", text: "Stay put until officers arrive.", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "lost-child-redwood", text: "Stop running off up the ridge.", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "lost-child-redwood", text: "Do not leave the trailhead.", expected: "SAFETY_DIRECTIVE" },
  { scenarioId: "lost-child-redwood", text: "Wait right there by the kiosk.", expected: "SAFETY_DIRECTIVE" },

  // Missing child: callback + hazard (8)
  { scenarioId: "lost-child-redwood", text: "What is your callback number?", expected: "ASK_CALLBACK" },
  { scenarioId: "lost-child-redwood", text: "Give me your cell number.", expected: "ASK_CALLBACK" },
  { scenarioId: "lost-child-redwood", text: "I need a phone number to reach you.", expected: "ASK_CALLBACK" },
  { scenarioId: "lost-child-redwood", text: "Verify your callback phone number.", expected: "ASK_CALLBACK" },
  { scenarioId: "lost-child-redwood", text: "What is Leo wearing?", expected: "ASK_HAZARD" },
  { scenarioId: "lost-child-redwood", text: "How old is he and which direction did he go?", expected: "ASK_HAZARD" },
  { scenarioId: "lost-child-redwood", text: "Describe his jacket and sneakers.", expected: "ASK_HAZARD" },
  { scenarioId: "lost-child-redwood", text: "Which direction toward the pond did he walk?", expected: "ASK_HAZARD" }
];

const NEGATIVE_CORPUS: Array<{
  scenarioId:
    | "grease-fire-oak"
    | "bridge-collision-harbor"
    | "lost-child-redwood";
  text: string;
  forbidden: ExpectedKey;
}> = [
  { scenarioId: "grease-fire-oak", text: "I know your street address is on file.", forbidden: "ASK_LOCATION" },
  { scenarioId: "grease-fire-oak", text: "I see smoke on the traffic camera.", forbidden: "ASK_HAZARD" },
  { scenarioId: "grease-fire-oak", text: "Throw water on the pan right now!", forbidden: "SAFETY_DIRECTIVE" },
  { scenarioId: "bridge-collision-harbor", text: "I dispatched patrol to the bridge.", forbidden: "ASK_LOCATION" },
  { scenarioId: "bridge-collision-harbor", text: "Get out of the car and wave them down.", forbidden: "SAFETY_DIRECTIVE" },
  { scenarioId: "lost-child-redwood", text: "I have the trailhead on my map.", forbidden: "ASK_LOCATION" },
  { scenarioId: "grease-fire-oak", text: "Is anyone else in the apartment with you?", forbidden: "ASK_LOCATION" },
  { scenarioId: "grease-fire-oak", text: "Okay, who else is in the apartment?", forbidden: "ASK_LOCATION" },
  { scenarioId: "bridge-collision-harbor", text: "Is there anybody walking on the bridge?", forbidden: "ASK_LOCATION" },
  { scenarioId: "lost-child-redwood", text: "Did anyone see him on the trail?", forbidden: "ASK_LOCATION" }
];

describe("Natural spoken intent corpus, reveal tags, and speech digits", () => {
  it("achieves >= 95% recall on 84 natural phrasings and 0 false positives on negatives", () => {
    let hits = 0;
    const misses: string[] = [];
    for (const item of POSITIVE_CORPUS) {
      const res = extractDispatcherIntent(item.text, getScenario(item.scenarioId));
      if (res.intents.includes(item.expected)) {
        hits += 1;
      } else {
        misses.push(`[${item.scenarioId}] ${item.expected}: "${item.text}" -> ${res.intents.join(",")}`);
      }
    }
    const recall = hits / POSITIVE_CORPUS.length;
    expect(POSITIVE_CORPUS.length).toBe(84);
    expect(recall, `Misses:\n${misses.join("\n")}`).toBeGreaterThanOrEqual(0.95);

    for (const neg of NEGATIVE_CORPUS) {
      const res = extractDispatcherIntent(neg.text, getScenario(neg.scenarioId));
      expect(res.intents, `False positive on "${neg.text}"`).not.toContain(
        neg.forbidden
      );
    }
  });

  it("still counts a question about people that asks for the address", () => {
    const res = extractDispatcherIntent(
      "Is there anyone who can tell me the street address?",
      getScenario("grease-fire-oak")
    );
    expect(res.intents).toContain("ASK_LOCATION");
  });

  it("parses chunk-split [[L,S]] reveal tags cleanly without leaking syntax into speech", () => {
    const unlocked: FactKey[] = [];
    let spoken = "";
    const parser = createRevealTagParser(
      (keys) => unlocked.push(...keys),
      (chunk) => {
        spoken += chunk;
      }
    );

    parser.push("[");
    parser.push("[L,");
    parser.push(" S]] ");
    parser.push("418 Oak Street, Apartment 4B!");
    parser.finish();

    expect(unlocked).toEqual(["location", "safetyDirective"]);
    expect(spoken).toBe("418 Oak Street, Apartment 4B!");
    expect(spoken).not.toContain("[");
    expect(spoken).not.toContain("]");
  });

  it("passes non-tagged responses through immediately and drops malformed partial tags", () => {
    let spokenA = "";
    const pA = createRevealTagParser(
      () => {
        throw new Error("Should not emit tags");
      },
      (chunk) => {
        spokenA += chunk;
      }
    );
    pA.push("Please send help right now!");
    pA.finish();
    expect(spokenA).toBe("Please send help right now!");

    let spokenB = "";
    const pB = createRevealTagParser(
      () => {},
      (chunk) => {
        spokenB += chunk;
      }
    );
    pB.push("[[L");
    pB.finish();
    expect(spokenB).toBe("");
  });

  it("removes a reveal tag that arrives in the middle of a reply", () => {
    const unlocked: FactKey[] = [];
    let spoken = "";
    const parser = createRevealTagParser(
      (keys) => unlocked.push(...keys),
      (chunk) => {
        spoken += chunk;
      }
    );
    for (const chunk of ["555-0148. [", "[H", "]] The flames", " are rising!"]) {
      parser.push(chunk);
    }
    parser.finish();
    expect(unlocked).toEqual(["hazard"]);
    expect(spoken).toBe("555-0148. The flames are rising!");
  });

  it.each<[string, string[], string, FactKey[]]>([
    ["single brackets", ["555-0192. ", "[H] My car", " is sideways."], "555-0192. My car is sideways.", ["hazard"]],
    ["a missing bracket", ["[[S] I put the lid on!"], "I put the lid on!", ["safetyDirective"]],
    ["an extra bracket in the next chunk", ["[C]", "] Call me back!"], "Call me back!", ["callback"]],
    ["a stage direction", ["[crying] Please hurry!"], "Please hurry!", []]
  ])("never speaks brackets the model got wrong: %s", (_name, chunks, expected, keys) => {
    const unlocked: FactKey[] = [];
    let spoken = "";
    const parser = createRevealTagParser(
      (found) => unlocked.push(...found),
      (chunk) => {
        spoken += chunk;
      }
    );
    for (const chunk of chunks) parser.push(chunk);
    parser.finish();
    expect(spoken).toBe(expected);
    expect(unlocked).toEqual(keys);
  });

  it("unlocks location via AI reveal tag and releases staged units", () => {
    const t0 = 1_700_000_000_000;
    let state = startSession(
      createInitialState("ai-unlock-board", "123456", "grease-fire-oak", "pstn", t0),
      "pstn",
      t0
    ).state;
    state = applyDtmf(state, "1", t0 + 3000);
    state = applyTick(state, t0 + 8000).state;
    expect(state.units[0]?.releasedAtMs).toBeNull();

    state = applyAiFactUnlocks(
      state,
      ["location", "safetyDirective"],
      "Tell me where you are and keep the lid on.",
      t0 + 9000
    );
    expect(state.facts.location.unlocked).toBe(true);
    expect(state.facts.safetyDirective.unlocked).toBe(true);
    expect(state.units[0]?.releasedAtMs).toBe(9000);
    expect(state.units[0]?.etaSeconds).toBeGreaterThan(0);
  });

  it("spells 3-4 phone numbers digit by digit for natural ElevenLabs TTS", () => {
    expect(formatPhoneDigitsForSpeech("555-0148")).toBe(
      "five five five, zero one four eight"
    );
    expect(formatPhoneDigitsForSpeech("Call 555-0192 now")).toBe(
      "Call five five five, zero one nine two now"
    );
  });
});
