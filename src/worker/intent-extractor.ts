import type { DispatcherIntent } from "../shared/protocol";
import type { ScenarioDefinition } from "./scenarios";

export interface IntentAnalysis {
  intents: DispatcherIntent[];
  primary: DispatcherIntent;
  dismissive: boolean;
  unsafeDirective: boolean;
}

const LOCATION_REGEXES = [
  /\b(address|location|where are you|where is|street|apartment|apt|milepost|trailhead|trail|entrance|bridge|cross street|where at)\b/i
];

const CALLBACK_REGEXES = [
  /\b(callback|call back|phone number|your number|number you|reach you|cell number|cellphone|digits|contact number)\b/i
];

const STATUS_REGEXES = [
  /\b(on the way|on their way|en route|dispatched|dispatching|rolling|fire truck|engine \d+|ambulance|paramedics?|medic \d+|ems|patrol|police|officers?|help is coming)\b/i,
  /\bsending\b[^.?!]{0,25}\b(fire|ems|medic|patrol|police|unit|engine|truck|help)\b/i
];

const CALM_REGEXES = [
  /\b(breathe|breath|calm down|listen to me|stay with me|stay on the line|i'm here|i am here|slow down|hear me|got you)\b/i
];

const GENERAL_HAZARD_REGEXES = [
  /\b(what is burning|what's burning|anyone injured|anyone hurt|how old|what does he look like|what happened|describe)\b/i
];

const DISMISSIVE_REGEXES = [
  /\b(shut up|figure it out|not my problem|stop crying|whatever)\b/i
];

const NEGATION_PREFIX = /\b(do not|don't|never|stop|no)\b/i;

function matchesAny(text: string, patterns: RegExp[]): boolean {
  return patterns.some((re) => re.test(text));
}

export function extractDispatcherIntent(
  utterance: string,
  scenario: ScenarioDefinition
): IntentAnalysis {
  const cleaned = utterance.trim();
  const intents: DispatcherIntent[] = [];

  if (matchesAny(cleaned, DISMISSIVE_REGEXES)) {
    intents.push("DISMISSIVE");
  }

  const safetyHit = matchesAny(cleaned, scenario.safetyRegexes);
  const unsafeHit =
    matchesAny(cleaned, scenario.unsafeRegexes) &&
    !NEGATION_PREFIX.test(cleaned);

  if (unsafeHit) {
    intents.push("UNSAFE_DIRECTIVE");
  } else if (safetyHit) {
    intents.push("SAFETY_DIRECTIVE");
  }

  if (matchesAny(cleaned, LOCATION_REGEXES)) {
    intents.push("ASK_LOCATION");
  }
  if (matchesAny(cleaned, CALLBACK_REGEXES)) {
    intents.push("ASK_CALLBACK");
  }
  if (
    matchesAny(cleaned, GENERAL_HAZARD_REGEXES) ||
    matchesAny(cleaned, scenario.hazardRegexes)
  ) {
    intents.push("ASK_HAZARD");
  }
  if (matchesAny(cleaned, STATUS_REGEXES)) {
    intents.push("STATUS_UPDATE");
  }
  if (matchesAny(cleaned, CALM_REGEXES)) {
    intents.push("CALM_REASSURE");
  }

  if (intents.length === 0) {
    intents.push("GENERAL");
  }

  return {
    intents,
    primary: intents[0] ?? "GENERAL",
    dismissive: intents.includes("DISMISSIVE"),
    unsafeDirective: unsafeHit
  };
}
