import type { FactKey, TranscriptEntry } from "../shared/protocol";
import {
  asksForCallback,
  extractDispatcherIntent,
  isInformationQuestion,
  isPeopleQuestion,
  isQuestionClause,
  splitClausesWithMarks,
  type ParsedClause
} from "./intent-extractor";
import type { ScenarioDefinition } from "./scenarios";

// The caller model may tag a fact on wording the keyword rules miss. These wider
// topics check that the dispatcher did raise it, so a fact the caller blurts out
// on its own never earns points.
const NUMBER_TOPIC =
  /(?<!\b(?:apartment|apt|unit|house|street|building|floor|lane|badge|plate|room)\s)\bnumber\b(?!\s+of\b)|(?<!\b(?:on|off|down|up|drop|hold)\s+(?:(?:the|your)\s+)?)\b(?:phone|cell|mobile)\b(?!\s+down\b)|\b(?:digits|callback)\b|\b(?:call|ring|dial|reach|contact)\s+you\b/i;

const PLACE_TOPIC =
  /\b(?:where|address|location|street|apartment|apt|unit|building|floor|landmarks?|near(?:est|by)?|bridge|mile\s?(?:post|marker)|trail|trailhead|entrance)\b|\b(?:what|which)\s+park\b|\bdirection\s+(?:(?:are|were)\s+)?you\b/i;
const FIND_CALLER_TOPIC =
  /\b(?:find|locate|get\s+to|come\s+to)\s+you\b|\byour\s+(?:exact\s+)?(?:address|location|position)\b/i;

const HAZARD_TOPIC =
  /\b(?:happen(?:ed|ing)?|going\s+on|burn\w*|fire|smoke|flames?|hurt|injur\w*|anyone|anybody|someone|alone|trapped|spread\w*|wearing|wore|clothes|clothing|looks?|describe|age|old|tall|hair|colou?r|direction|lane|airbags?|fuel|leak\w*|traffic|block\w*)\b|\bhave\s+on\b|\btell\s+me\s+about\b|\byou\s+see\b|\bare\s+you\s+(?:okay|ok|alright|safe)\b/i;

const LINE_REASSURANCE =
  /\b(?:on\s+the\s+(?:line|phone)|with\s+me|stay\s+calm)\b/i;

const SPOKEN_DIGITS: Record<string, string> = {
  zero: "0",
  oh: "0",
  one: "1",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9"
};

function digitsIn(text: string): string {
  return text
    .toLowerCase()
    .replace(/\b[a-z]+\b/g, (word) => SPOKEN_DIGITS[word] ?? word)
    .replace(/\D/g, "");
}

/** True when the text says the caller's own address or phone number. */
function statesFact(
  key: "location" | "callback",
  text: string,
  scenario: ScenarioDefinition
): boolean {
  return key === "location"
    ? scenario.addressReadbackRegex.test(text)
    : digitsIn(text).includes(scenario.callbackNumber.slice(-4));
}

function mentionsNumber(clause: ParsedClause): boolean {
  return asksForCallback(clause, NUMBER_TOPIC);
}

/**
 * The dispatcher checks a fact the caller gave away earlier, by reading it back
 * or by asking about "that number".
 */
export function confirmsVolunteeredFact(
  key: "location" | "callback",
  dispatcherText: string,
  transcript: TranscriptEntry[],
  scenario: ScenarioDefinition
): boolean {
  const alreadyHeard = transcript.some(
    (turn) => turn.speaker === "caller" && statesFact(key, turn.text, scenario)
  );
  if (!alreadyHeard) return false;
  return (
    statesFact(key, dispatcherText, scenario) ||
    (key === "callback" &&
      splitClausesWithMarks(dispatcherText).some(mentionsNumber))
  );
}

/** Whether the dispatcher's own words support a fact tagged by the caller model. */
export function dispatcherRaisedFact(
  key: FactKey,
  dispatcherText: string,
  scenario: ScenarioDefinition
): boolean {
  const { intents, unsafeDirective } = extractDispatcherIntent(
    dispatcherText,
    scenario
  );
  const clauses = splitClausesWithMarks(dispatcherText);

  switch (key) {
    case "callback":
      return intents.includes("ASK_CALLBACK") || clauses.some(mentionsNumber);
    case "location":
      return (
        intents.includes("ASK_LOCATION") ||
        clauses.some(
          (clause) =>
            !isPeopleQuestion(clause.clean) &&
            (FIND_CALLER_TOPIC.test(clause.clean) ||
              (isQuestionClause(clause) &&
                PLACE_TOPIC.test(clause.clean) &&
                !mentionsNumber(clause)))
        )
      );
    case "hazard":
      return (
        intents.includes("ASK_HAZARD") ||
        clauses.some(
          (clause) =>
            HAZARD_TOPIC.test(clause.clean) &&
            (isQuestionClause(clause) || /^any\b/i.test(clause.clean))
        )
      );
    case "safetyDirective":
      return (
        !unsafeDirective &&
        (intents.includes("SAFETY_DIRECTIVE") ||
          clauses.some(
            (clause) =>
              !isInformationQuestion(clause) &&
              !LINE_REASSURANCE.test(clause.clean) &&
              scenario.safetyOrderRegexes.some((re) => re.test(clause.clean))
          ))
      );
  }
}
