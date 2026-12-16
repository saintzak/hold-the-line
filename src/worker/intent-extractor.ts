import type { DispatcherIntent } from "../shared/protocol";
import type { ScenarioDefinition } from "./scenarios";

export interface IntentAnalysis {
  intents: DispatcherIntent[];
  primary: DispatcherIntent;
  dismissive: boolean;
}

const LOCATION_PATTERNS = [
  "address",
  "location",
  "where are you",
  "where is",
  "street",
  "apartment",
  "apt",
  "milepost",
  "trail",
  "entrance",
  "bridge",
  "cross street",
  "where at"
];

const CALLBACK_PATTERNS = [
  "callback",
  "call back",
  "phone number",
  "your number",
  "number you",
  "reach you",
  "cell",
  "digits",
  "contact number"
];

const GENERAL_SAFETY_PATTERNS = [
  "do not ",
  "don't ",
  "never ",
  "stop ",
  "turn off",
  "shut off",
  "stay inside",
  "stay put",
  "stay right there",
  "stay on the trail",
  "seatbelt",
  "buckle",
  "hazards",
  "lid",
  "cover",
  "step back",
  "get out"
];

const STATUS_PATTERNS = [
  "on the way",
  "on their way",
  "en route",
  "dispatched",
  "dispatching",
  "sending",
  "rolling",
  "fire truck",
  "engine",
  "ambulance",
  "medic",
  "ems",
  "patrol",
  "police",
  "officers",
  "help is coming",
  "units"
];

const CALM_PATTERNS = [
  "breathe",
  "breath",
  "calm",
  "listen to me",
  "stay with me",
  "stay on the line",
  "i'm here",
  "i am here",
  "slow down",
  "hear me",
  "got you"
];

const GENERAL_HAZARD_PATTERNS = [
  "what is burning",
  "what's burning",
  "hurt",
  "injured",
  "bleeding",
  "anyone else",
  "wearing",
  "look like",
  "how old",
  "what happened",
  "describe",
  "flames",
  "smoke",
  "traffic",
  "pond"
];

const DISMISSIVE_PATTERNS = [
  "shut up",
  "figure it out",
  "not my problem",
  "stop crying",
  "whatever"
];

function includesAny(haystack: string, needles: string[]): boolean {
  return needles.some((needle) => haystack.includes(needle));
}

export function extractDispatcherIntent(
  utterance: string,
  scenario: ScenarioDefinition
): IntentAnalysis {
  const lower = utterance.toLowerCase().trim();
  const intents: DispatcherIntent[] = [];

  if (includesAny(lower, DISMISSIVE_PATTERNS)) {
    intents.push("DISMISSIVE");
  }
  if (
    includesAny(lower, GENERAL_SAFETY_PATTERNS) ||
    includesAny(lower, scenario.safetyKeywords)
  ) {
    intents.push("SAFETY_DIRECTIVE");
  }
  if (includesAny(lower, LOCATION_PATTERNS)) {
    intents.push("ASK_LOCATION");
  }
  if (includesAny(lower, CALLBACK_PATTERNS)) {
    intents.push("ASK_CALLBACK");
  }
  if (
    includesAny(lower, GENERAL_HAZARD_PATTERNS) ||
    includesAny(lower, scenario.hazardKeywords)
  ) {
    intents.push("ASK_HAZARD");
  }
  if (includesAny(lower, STATUS_PATTERNS)) {
    intents.push("STATUS_UPDATE");
  }
  if (includesAny(lower, CALM_PATTERNS)) {
    intents.push("CALM_REASSURE");
  }

  if (intents.length === 0) {
    intents.push("GENERAL");
  }

  return {
    intents,
    primary: intents[0] ?? "GENERAL",
    dismissive: intents.includes("DISMISSIVE")
  };
}
