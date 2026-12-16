import type { DispatcherIntent } from "../shared/protocol";
import type { ScenarioDefinition } from "./scenarios";

export interface IntentAnalysis {
  intents: DispatcherIntent[];
  primary: DispatcherIntent;
  dismissive: boolean;
  unsafeDirective: boolean;
}

const LOCATION_REGEXES = [
  /\b(address|location|where|street|apartment|apt|milepost|trailhead|trail|entrance|bridge|cross street)\b/i,
  /(?:^|[\s,])(địa chỉ|ở đâu|chỗ nào|số nhà|đường nào)(?:$|[\s,.?!])/i
];

const CALLBACK_REGEXES = [
  /\b(callback|call back|phone number|your number|number you|reach you|cell number|cellphone|digits|contact number)\b/i,
  /(?:^|[\s,])(số điện thoại|số gọi lại|gọi lại)(?:$|[\s,.?!])/i
];

const STATUS_REGEXES = [
  /\b(on the way|on their way|en route|dispatched|dispatching|rolling|fire truck|engine \d+|ambulance|paramedics?|medic \d+|ems|patrol|police|officers?|help is coming)\b/i,
  /\bsending\b[^,;.!?]{0,25}\b(fire|ems|medic|patrol|police|unit|engine|truck|help)\b/i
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

const CLAUSE_NEGATED_ACTION =
  /\b(?:(?:do not|don't|never)\s+(?:(?:ever|even|you|just|try\s+to|go)\s+){0,2}(?:throw|pour|dump|use|splash|put|get out|step out|unbuckle|take off|wave|check|sprint|run up|leave|walk away)|stop\s+trying\s+to\s+(?:throw|pour|dump|use|splash|put|get out|step out|unbuckle|take off|wave|check|sprint|run up|leave|walk away)|stop\s+(?:throwing|pouring|dumping|using|splashing|putting|getting out|stepping out|unbuckling|taking off|waving|checking|sprinting|running|leaving|walking away))\b/i;

function matchesAny(text: string, patterns: RegExp[]): boolean {
  return patterns.some((re) => re.test(text));
}

function splitClauses(text: string): string[] {
  return text
    .split(/[,;.!?]+/)
    .map((c) => c.trim())
    .filter(Boolean);
}

export function extractDispatcherIntent(
  utterance: string,
  scenario: ScenarioDefinition
): IntentAnalysis {
  const cleaned = utterance.trim();
  const clauses = splitClauses(cleaned);
  const intents: DispatcherIntent[] = [];

  if (matchesAny(cleaned, DISMISSIVE_REGEXES)) {
    intents.push("DISMISSIVE");
  }

  let unsafeClauseFound = false;
  let safeClauseFound = false;

  for (const clause of clauses) {
    const clauseNegated = CLAUSE_NEGATED_ACTION.test(clause);
    const clauseUnsafe =
      matchesAny(clause, scenario.unsafeRegexes) && !clauseNegated;
    if (clauseUnsafe) {
      unsafeClauseFound = true;
      continue;
    }
    if (matchesAny(clause, scenario.safetyRegexes)) {
      safeClauseFound = true;
    }
  }

  if (unsafeClauseFound) {
    intents.push("UNSAFE_DIRECTIVE");
  } else if (safeClauseFound) {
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
    unsafeDirective: unsafeClauseFound
  };
}
