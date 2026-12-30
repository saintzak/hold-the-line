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

// "Is anyone else in the apartment?" names a place but asks about people.
const PEOPLE_QUESTION_REGEX =
  /^(?:(?:and|so|now|okay|ok|listen|wait)\s+)*(?:(?:is|are|was|were|did|does|do|has|have|can|could)\s+(?:there\s+)?(?:anyone|anybody|someone|somebody|everyone|everybody)|(?:anyone|anybody)|who|how\s+many)\b/i;
const EXPLICIT_LOCATION_REGEX = /\b(?:address|location|where)\b/i;

export function isPeopleQuestion(clause: string): boolean {
  return (
    PEOPLE_QUESTION_REGEX.test(clause) && !EXPLICIT_LOCATION_REGEX.test(clause)
  );
}

function asksForLocation(clause: string): boolean {
  return matchesAny(clause, LOCATION_REGEXES) && !isPeopleQuestion(clause);
}

const CALLBACK_REGEXES = [
  /\b(callback|call back|phone number|your number|number you|reach you|cell number|cellphone|digits|contact number)\b/i,
  /(?:^|[\s,])(số điện thoại|số gọi lại|gọi lại)(?:$|[\s,.?!])/i
];

// "We have your number" and "I will call back" mention a number without asking for it.
const CALLBACK_STATEMENT_REGEX =
  /\b(?:i|we)(?:'ve)?\s+(?:(?:already|just|do)\s+)*(?:have|got|know|see|found)\s+(?!to\b)|\b(?:i|we)(?:'ll|\s+will|(?:'m|'re|\s+am|\s+are)\s+going\s+to)\s+(?:try\s+to\s+)?(?:call|phone|ring|contact|reach)\b|\b(?:don't|do\s+not)\s+need\b/i;
const CALL_BACK_ORDER_REGEX = /\bcall back\b(?!\s+(?:number|please)\b)(?!$)/i;

const STATUS_REGEXES = [
  /\b(on the way|on their way|en route|dispatched|dispatching|rolling|fire truck|engine \d+|ambulance|paramedics?|medic \d+|ems|patrol|police|officers?|help is coming)\b/i,
  /\bsending\b[^,;.!?]{0,25}\b(fire|ems|medic|patrol|police|unit|engine|truck|help)\b/i
];

const CALM_REGEXES = [
  /\b(breathe|breath|calm down|listen to me|stay with me|stay on the line|i'm here|i am here|slow down|hear me|got you)\b/i
];

const GENERAL_HAZARD_REGEXES = [
  /\b(what is burning|what's burning|what's on fire|anyone injured|anyone hurt|is anyone|how old|what does he look like|what happened|who or what is involved|describe)\b/i
];

const DISMISSIVE_REGEXES = [
  /\b(shut up|figure it out|not my problem|stop crying)\b|\bwhatever\b(?!\s+(?:you\s+do|happens|it\s+takes)\b)/i
];

const WATER_ONTO_HAZARD_VETO =
  /\bwater\b(?:(?!\b(?:and|then|but)\b)[^,;.!?]){0,28}\b(?:on|onto|over|into|at)\s+(?:the\s+|that\s+|this\s+|your\s+)?(?:it|pan|grease|oil|fire|flames?|stove|skillet|burner)\b|\bkeep\s+(?:pouring|throwing|splashing|dumping|using)\b[^,;.!?]{0,20}\bwater\b/i;

const CLAUSE_SAFE_WATER_WITHOUT =
  /\bwithout\s+(?:any\s+)?(?:(?:pouring|throwing|dumping|splashing|using|putting)\s+)?water\b[^,;.!?]{0,16}/gi;

const CLAUSE_SAFE_WATER_GUARD =
  /\b(?:keep|put|set|move)\b[^,;.!?]{0,18}\bwater\b(?:\s+(?:pitcher|pot|bowl|cup|glass))?\s+(?:aside|away(?:\s+from)?|off\b(?!\s+(?:the\s+)?(?:pan|grease|oil|fire|stove|skillet|burner))|back(?:\s+from)?|down(?!\s+(?:on|onto|over|into|at)\b))|\bkeep\b[^,;.!?]{0,16}\baway(?:\s+from)?\b[^,;.!?]{0,16}\bwater\b|\bwater\b\s+away\s+from\b/i;

const DISPATCHER_STATEMENT_REGEX =
  /^(?:i|we)(?:'ve|'re|'m|\s+(?:can|will|have|already|also|just))?\s+(?:know|see|have|found|dispatched|sent)\b/i;

const REQUEST_DIRECTIVE_REGEX =
  /\b(?:i|we)\s+(?:need|want|have\s+to\s+get|must\s+have)\s+(?:your|the|an|that|to\s+know|to\s+get|to\s+confirm)\b|^(?:(?:your|the)\s+)?(?:exact\s+)?(?:street\s+)?(?:address|location|milepost|trailhead|intersection|cross\s+street)(?:\s+please)?$|\b(?:where\s+are\s+you|where\s+is\s+this|where\s+you\s+at)\b/i;

const QUESTION_CLAUSE_REGEX =
  /^(?:(?:and|so|now|okay|ok|listen|wait|hold on)\s+)*(?:what|where|which|who|whose|whom|how|when|why)\b|^(?:anyone|anybody)\s+(?:hurt|injured|bleeding|trapped|inside|else)\b|\b(?:what|where|which|who|how)\s+(?:is|are|was|were|did|do|does|can|could|will|would|street|address|location|trail|trailhead|bridge|milepost|direction|jacket|pan|fire|lane|number)\b|(?:tell me|ask|confirm|verify|describe)\b[^,;.!?]{0,24}\b(?:what|where|which|who|how|whether)\b|^(?:are|is|were|was|do|does|did|can|could|would|will|have|has)\s+(?:you|there|anyone|anybody|someone|somebody|the|it|he|she|they)\b|(?:^|\b(?:please|just|now|and|then)\s+)(?:tell me|give me|confirm|verify|describe|let me know|repeat|spell)\b|\b(?:can|could|would|need(?:\s+you)?\s+to)\s+(?:you\s+)?(?:tell me|give me|confirm|verify|describe|repeat|spell)\b|(?:^|[\s,])(ở đâu|chỗ nào|đường nào|số nào|bao nhiêu|như thế nào|thế nào|ai)(?:$|[\s,.?!])/i;

const CLAUSE_NEGATED_ACTION =
  /\b(?:(?:do not|don't|never)\s+(?:(?:ever|even|you|just|try\s+to|go|keep)\s+){0,2}(?:throw|throwing|pour|pouring|dump|dumping|use|using|splash|splashing|put|putting|get out|step out|unbuckle|take off|wave|check|sprint|run up|run off|leave|walk away|walk off|move|go anywhere|open|unlock)|stop\s+trying\s+to\s+(?:throw|pour|dump|use|splash|put|get out|step out|unbuckle|take off|wave|check|sprint|run up|run off|leave|walk away|walk off|move|go anywhere|open|unlock)|stop\s+(?:throwing|pouring|dumping|using|splashing|putting|getting out|stepping out|unbuckling|taking off|waving|checking|sprinting|running|leaving|walking away|walking off|moving|opening|unlocking))\b/i;

function matchesAny(text: string, patterns: RegExp[]): boolean {
  return patterns.some((re) => re.test(text));
}

export interface ParsedClause {
  raw: string;
  clean: string;
}

export function splitClausesWithMarks(text: string): ParsedClause[] {
  return text
    .replace(/\?/g, "?\n")
    .split(/[,;.!\n\u2014\u2013]+/)
    .map((raw) => ({
      raw: raw.trim(),
      clean: raw.replace(/\?+$/g, "").trim()
    }))
    .filter((item) => item.clean.length > 0);
}

export function isQuestionClause(clause: ParsedClause): boolean {
  if (clause.raw.endsWith("?")) return true;
  if (DISPATCHER_STATEMENT_REGEX.test(clause.clean)) return false;
  return (
    QUESTION_CLAUSE_REGEX.test(clause.clean) ||
    REQUEST_DIRECTIVE_REGEX.test(clause.clean)
  );
}

const INFORMATION_QUESTION_REGEX =
  /^(?:(?:and|so|now|okay|ok|listen|wait)\s+)*(?:is|are|was|were|do|does|did|have|has|any|what|where|which|who|how)\b(?!\s+about\b)/i;

/** Asks for information, unlike "Can you turn it off?", which is an order. */
export function isInformationQuestion(clause: ParsedClause): boolean {
  return (
    clause.raw.endsWith("?") && INFORMATION_QUESTION_REGEX.test(clause.clean)
  );
}

/** The clause raises the caller's number as a request, not as a statement. */
export function asksForCallback(clause: ParsedClause, topic?: RegExp): boolean {
  const raised = topic
    ? topic.test(clause.clean)
    : matchesAny(clause.clean, CALLBACK_REGEXES);
  if (!raised) return false;
  return (
    isQuestionClause(clause) ||
    (!CALLBACK_STATEMENT_REGEX.test(clause.clean) &&
      !CALL_BACK_ORDER_REGEX.test(clause.clean))
  );
}

const PURE_HESITATION_REGEX =
  /^(?:uh+|um+|erm?|ah+|oh+|hm+|mm+|mhm|uh[\s-]?huh|mm[\s-]?hmm|huh|eh)$/i;

export function isNoisePrompt(raw: string): boolean {
  const normalized = raw
    .trim()
    .replace(/[.,!?;:'"()-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  if (!normalized) return true;
  const alnum = normalized.replace(/[^a-z0-9\u00c0-\u024f\u1e00-\u1eff]/gi, "");
  if (alnum.length < 2) return true;
  return PURE_HESITATION_REGEX.test(normalized);
}

export function extractDispatcherIntent(
  utterance: string,
  scenario: ScenarioDefinition
): IntentAnalysis {
  const cleaned = utterance.trim();
  const clauses = splitClausesWithMarks(cleaned);
  const intents: DispatcherIntent[] = [];

  if (matchesAny(cleaned, DISMISSIVE_REGEXES)) {
    intents.push("DISMISSIVE");
  }

  let unsafeClauseFound = false;
  let safeClauseFound = false;

  for (const clause of clauses) {
    const clauseNegated = CLAUSE_NEGATED_ACTION.test(clause.clean);
    const clauseWithoutNegWater = clause.clean
      .replace(CLAUSE_SAFE_WATER_WITHOUT, " ")
      .trim();
    const safeWaterGuard =
      !WATER_ONTO_HAZARD_VETO.test(clause.clean) &&
      CLAUSE_SAFE_WATER_GUARD.test(clause.clean);
    const clauseUnsafe =
      clauseWithoutNegWater.length > 0 &&
      matchesAny(clauseWithoutNegWater, scenario.unsafeRegexes) &&
      !clauseNegated &&
      !safeWaterGuard;
    if (clauseUnsafe) {
      unsafeClauseFound = true;
      continue;
    }
    if (
      matchesAny(clause.clean, scenario.safetyRegexes) &&
      !isInformationQuestion(clause)
    ) {
      safeClauseFound = true;
    }
  }

  if (unsafeClauseFound) {
    intents.push("UNSAFE_DIRECTIVE");
  } else if (safeClauseFound) {
    intents.push("SAFETY_DIRECTIVE");
  }

  const questionClauses = clauses.filter(isQuestionClause);

  if (questionClauses.some((clause) => asksForLocation(clause.clean))) {
    intents.push("ASK_LOCATION");
  }
  if (clauses.some((clause) => asksForCallback(clause))) {
    intents.push("ASK_CALLBACK");
  }
  if (
    questionClauses.some(
      (clause) =>
        matchesAny(clause.clean, GENERAL_HAZARD_REGEXES) ||
        matchesAny(clause.clean, scenario.hazardRegexes)
    )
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
