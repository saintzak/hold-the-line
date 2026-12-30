import type {
  DispatcherIntent,
  Point2D,
  ScenarioId,
  ScenarioSummary,
  UnitId
} from "../shared/protocol";

export interface ScenarioUnitRoute {
  id: UnitId;
  label: string;
  kind: "FIRE" | "EMS" | "PATROL";
  dtmfDigit: "1" | "2" | "3";
  station: Point2D;
  route: Point2D[];
}

export interface ScenarioEscalation {
  atMs: number;
  line: string;
  hazardUpdate: string;
  summaryNote: string;
}

export const NARRATOR_SAY_VOICE = "Polly.Matthew-Neural";

export interface ScenarioDefinition extends ScenarioSummary {
  voiceId: string;
  incidentLabel: string;
  locationHint: string;
  address: string;
  /** Matches the address when either side says it out loud. */
  addressReadbackRegex: RegExp;
  callbackNumber: string;
  hazardSummary: string;
  safetyRuleSummary: string;
  incidentPoint: Point2D;
  openingMonologue: string;
  silencePrompts: [string, string];
  silencePromptsAfterSafety: [string, string];
  escalation: ScenarioEscalation;
  arrivalClosingLine: string;
  safetyRegexes: RegExp[];
  /** Looser orders that count only when the caller model also tags the safety step. */
  safetyOrderRegexes: RegExp[];
  unsafeRegexes: RegExp[];
  hazardRegexes: RegExp[];
  unitRoutes: ScenarioUnitRoute[];
  personaPrompt: string;
  fallbackReplies: {
    askLocationFirst: string;
    askLocationAgain: string;
    askCallback: string;
    askHazard: string;
    safetyApplied: string;
    safetyNeeded: string;
    unsafePushback: string;
    statusWithUnit: string;
    statusWithoutUnit: string;
    calmReassure: string;
    dismissivePushback: string;
    generalPanicked: string;
    generalCalming: string;
  };
}

const STATION_FIRE: Point2D = { x: 140, y: 125 };
const STATION_EMS: Point2D = { x: 845, y: 140 };
const STATION_PATROL: Point2D = { x: 180, y: 505 };

export const SCENARIOS: Record<ScenarioId, ScenarioDefinition> = {
  "grease-fire-oak": {
    id: "grease-fire-oak",
    code: "Kitchen fire",
    title: "Apartment Kitchen Grease Fire",
    callerName: "Devon Kowalski",
    district: "North Oak Corridor",
    primaryUnitId: "E-14",
    secondaryUnitId: "M-07",
    voiceId: "UgBBYS2sOqTuMpoF3BR0-flash_v2_5-1.15_0.45_0.80",
    sttHints:
      "418 Oak Street, Apartment 4B, Devon Kowalski, 555-0148, grease fire, lid, baking soda, burner, Engine 14, Medic 7",
    incidentLabel: "418 Oak St · Apt 4B",
    locationHint: "North Oak Sector · Multi-unit residential",
    address: "418 Oak Street, Apartment 4B",
    addressReadbackRegex:
      /\b(?:418|four\s+(?:eighteen|one\s+eight))\b|\boak\s+street\b.*\b(?:4|four)\s?b\b/i,
    callbackNumber: "555-0148",
    hazardSummary: "Stovetop cooking oil flare-up spreading near cabinets",
    safetyRuleSummary:
      "Stop water pour; smother pan with metal lid and shut off burner",
    incidentPoint: { x: 610, y: 245 },
    openingMonologue:
      "Oh god please help me the whole stove just went up in flames and the oil popped everywhere and my smoke alarm is screaming and I filled a pitcher of water in the sink should I throw it on the pan right now before it hits the curtains?!",
    silencePrompts: [
      "Hello?! Are you still there? The oil is popping higher. Do I throw the water or not?!",
      "Please say something! Smoke is filling the hallway and I do not know if anyone is coming!"
    ],
    silencePromptsAfterSafety: [
      "Are you still on the line with me? The lid is holding the flames down, just let me know when fire gets close.",
      "Hello? I am staying back by the hallway door with the phone open. Can you tell me if crews are rolling?"
    ],
    escalation: {
      atMs: 25_000,
      line: "Oh god, the flames just jumped up into the wooden cabinets above the stove! Smoke is pouring into the hallway, should I get out and shut the door?!",
      hazardUpdate: "Fire spreading into upper cabinets; evacuate and close kitchen door",
      summaryNote: "Fire spread into upper cabinets before safety instruction."
    },
    arrivalClosingLine:
      "Wait, I hear the fire truck brakes outside on Oak Street! Engine 14 is coming up the stairs right now. Thank you for keeping me off the water.",
    safetyRegexes: [
      /\b(?:(?:do not|don't|never)\s+(?:(?:ever|even|you|just|try\s+to|go)\s+){0,2}(?:throw|pour|put|use|splash|dump)|stop\s+(?:trying\s+to\s+(?:throw|pour|put|use|splash|dump)|throwing|pouring|putting|using|splashing|dumping))\b[^,;.!?]{0,25}\bwater\b/i,
      /\b(?:no|never)\s+water\b/i,
      /\b(lid|cover|smother|baking soda|turn off|shut off|kill the burner|step back|get outside|evacuate)\b/i,
      /\bget out(?:\s+of\s+(?:the\s+)?(?:apartment|kitchen|building|there))?\b|\bleave\s+(?:the\s+)?(?:apartment|kitchen|building)\b|\b(?:close|shut)\s+(?:the\s+)?door\b/i,
      /(?:đừng|không được|không)\s+[^,;.!?]{0,20}(?:đổ|tạt|dùng)\s+nước|đậy nắp|tắt bếp/i
    ],
    safetyOrderRegexes: [
      /\b(?:put|place|slide|set|get|use|grab)\b[^,;.!?]{0,30}\b(?:lid|cover|baking|soda|sheet|tray|top|pan)\b/i,
      /\b(?:turn|shut|switch|cut|kill)\b[^,;.!?]{0,25}\b(?:off|burner|stove|heat|gas|oven)\b/i,
      /\b(?:do not|don't|never|no|stop|drop|dump out|set down|put down)\b[^,;.!?]{0,25}\b(?:water|pitcher|throw\w*|pour\w*)\b/i,
      /\b(?:get|step|stand|move|walk|go|leave)\b[^,;.!?]{0,25}\b(?:out|outside|away|hallway|kitchen)\b/i,
      /\b(?:step|stand|stay|move|keep)\b[^,;.!?]{0,12}\b(?:back|clear)\b/i
    ],
    unsafeRegexes: [
      /\b(throw|throwing|pour|pouring|dump|dumping|use|using|splash|splashing|put|putting)\b[^,;.!?]{0,25}\bwater\b/i,
      /\byes\b[^,;.!?]{0,20}\bwater\b/i
    ],
    hazardRegexes: [
      /\b(grease|oil|pan|stove|kitchen|smoke|flames?|fire|burning|hurt|injured|anyone else)\b/i
    ],
    quickUtterances: [
      {
        id: "oak-loc",
        label: "Ask address",
        covers: ["location"],
        utterance:
          "Devon, stop and listen: what is your exact street address and apartment?"
      },
      {
        id: "oak-safe",
        label: "Stop water pour",
        covers: ["safetyDirective"],
        utterance:
          "Do not pour water on grease! Turn the burner off, slide a metal lid over the pan, and step back."
      },
      {
        id: "oak-cb",
        label: "Callback number",
        covers: ["callback"],
        utterance:
          "Confirm your callback phone number in case we lose connection."
      },
      {
        id: "oak-status",
        label: "Units en route",
        covers: ["dispatch"],
        utterance:
          "I have Engine 14 rolling to 418 Oak Street right now. Stay low near the exit door with me."
      }
    ],
    unitRoutes: [
      {
        id: "E-14",
        label: "Engine E-14 (Fire)",
        kind: "FIRE",
        dtmfDigit: "1",
        station: STATION_FIRE,
        route: [
          STATION_FIRE,
          { x: 260, y: 125 },
          { x: 430, y: 185 },
          { x: 610, y: 185 },
          { x: 610, y: 245 }
        ]
      },
      {
        id: "M-07",
        label: "Medic M-07 (EMS)",
        kind: "EMS",
        dtmfDigit: "2",
        station: STATION_EMS,
        route: [
          STATION_EMS,
          { x: 750, y: 140 },
          { x: 690, y: 245 },
          { x: 610, y: 245 }
        ]
      },
      {
        id: "P-22",
        label: "Patrol P-22 (Police)",
        kind: "PATROL",
        dtmfDigit: "3",
        station: STATION_PATROL,
        route: [
          STATION_PATROL,
          { x: 350, y: 505 },
          { x: 480, y: 360 },
          { x: 610, y: 310 },
          { x: 610, y: 245 }
        ]
      }
    ],
    personaPrompt:
      "You are Devon Kowalski, terrified 911 caller with a kitchen grease fire at 418 Oak Street, Apartment 4B, on the third floor, callback 555-0148. You are holding a pitcher of water ready to throw on burning oil unless the dispatcher forcefully stops you. Keep replies under 26 words, breathless and natural. Never recite facts the dispatcher has not earned yet.",
    fallbackReplies: {
      askLocationFirst:
        "I am at 418 Oak Street, Apartment 4B, and flames are licking the microwave! Do I throw this water pitcher?!",
      askLocationAgain:
        "418 Oak Street, Apartment 4B, third floor right off the stairwell. Please hurry!",
      askCallback:
        "My number is 555-0148. Please just keep talking to me, the smoke detector will not stop!",
      askHazard:
        "It is cooking oil in a deep skillet, nobody else is inside, just thick black smoke near the vent hood.",
      safetyApplied:
        "Okay, okay, dropping the pitcher! Burner is off, I got the big steel pot lid slid over it. Flames stopped shooting up!",
      safetyNeeded:
        "The heat is blasting my face. Tell me what to do with this pan right now!",
      unsafePushback:
        "Wait, water on burning grease?! The oil just exploded higher off the pan. Tell me another way!",
      statusWithUnit:
        "Wait, you really already sent Fire? Okay, I am backing out toward the hallway door and staying on the line.",
      statusWithoutUnit:
        "Are trucks actually rolling yet?! I do not hear any sirens outside!",
      calmReassure:
        "Alright, I am breathing, holding the phone tight by the front door. Just stay with me until they arrive.",
      dismissivePushback:
        "Do not brush me off, my kitchen is burning! Tell me clearly what you need!",
      generalPanicked:
        "Wait, smoke is rolling across the ceiling. Ask me what you need or send a truck!",
      generalCalming:
        "Okay, the lid is holding the smoke down and I am waiting by the front door for the crew."
    }
  },
  "bridge-collision-harbor": {
    id: "bridge-collision-harbor",
    code: "Disabled vehicle · bridge",
    title: "Harbor Bridge Blind-Lane Spinout",
    callerName: "Nadia Okafor",
    district: "Harbor Viaduct",
    primaryUnitId: "P-22",
    secondaryUnitId: "M-07",
    voiceId: "ZF6FPAbjXT4488VcRRnw-flash_v2_5-1.15_0.45_0.80",
    sttHints:
      "Northbound Harbor Bridge, Milepost 6, Nadia Okafor, 555-0192, silver sedan, fast lane, seatbelt, hazard lights, Patrol 22, Medic 7",
    incidentLabel: "Harbor Bridge · MP 6 NB",
    locationHint: "Harbor Viaduct · Fast-lane visibility drop",
    address: "Northbound Harbor Bridge, Milepost 6",
    addressReadbackRegex: /\bmile\s?(?:post|marker)\s+(?:6|six)\b/i,
    callbackNumber: "555-0192",
    hazardSummary: "Disabled silver sedan sideways in lane 1 with fog traffic",
    safetyRuleSummary:
      "Stay belted inside vehicle with hazards on; do not step into traffic",
    incidentPoint: { x: 485, y: 350 },
    openingMonologue:
      "Hi I just hydroplaned into the center concrete divider on the bridge and my engine died in the fast lane and trucks are flying past in the fog I am taking my seatbelt off to check the bumper and wave them down...",
    silencePrompts: [
      "Hello?! An eighteen-wheeler just swerved right past my mirror. Are you still on the phone?!",
      "Please answer me! It is pitch dark in this fog and I need to know if police are blocking the lane!"
    ],
    silencePromptsAfterSafety: [
      "Are you still there? My belt is tight and hazards are blinking, just tell me how close police are.",
      "Hello? Staying inside the driver seat watching my mirror. Please stay with me until the cruiser blocks the lane."
    ],
    escalation: {
      atMs: 25_000,
      line: "Whoa! A semi just clipped my side mirror when I cracked the door! Glass is everywhere, tell me what to do!",
      hazardUpdate: "Passing semi clipped mirror in fog; stay belted inside vehicle",
      summaryNote: "Passing truck clipped the mirror before caller secured inside."
    },
    arrivalClosingLine:
      "Wait, flashing blue lights in my rearview! Patrol 22 just angled across lane one behind me with flares out. I stayed buckled in the whole time.",
    safetyRegexes: [
      /\b(?:(?:do not|don't|never)\s+(?:(?:ever|even|you|just|try\s+to|go)\s+){0,2}(?:get out|step out|unbuckle|leave the car|open\s+(?:the\s+|your\s+)?door|unlock\s+(?:the\s+|your\s+)?door)|stop\s+(?:trying\s+to\s+(?:get out|step out|unbuckle|leave the car)|getting out|stepping out|unbuckling|leaving the car))\b/i,
      /\b(seatbelt|seat belt|buckle|buckled|stay inside|hazards?|flashers?)\b/i,
      /\b(?:stay|remain|keep)\s+(?:right\s+)?(?:in|inside)\s+(?:the\s+|your\s+)?(?:car|vehicle|sedan|seat)\b/i
    ],
    safetyOrderRegexes: [
      /\b(?:stay|remain|keep|sit|wait)\b[^,;.!?]{0,25}\b(?:car|vehicle|inside|put|seat|belt|buckled|still|where you are|doors?)\b/i,
      /\b(?:do not|don't|never|stop)\b[^,;.!?]{0,25}\b(?:out|doors?|exit|unbuckl\w*|mov\w*|leav\w*|walk\w*)\b/i,
      /\b(?:put|turn|switch|leave|keep)\b[^,;.!?]{0,20}\b(?:lights?|blinkers?|belt)\b/i,
      /\block\b[^,;.!?]{0,15}\bdoors?\b/i
    ],
    unsafeRegexes: [
      /\b(get out|step out|unbuckle|take off your seatbelt|wave them down|check the bumper)\b/i
    ],
    hazardRegexes: [
      /\b(hurt|injured|airbag|bleeding|lane|trucks?|fog|fuel|sedan|anyone else)\b/i
    ],
    quickUtterances: [
      {
        id: "brg-loc",
        label: "Ask milepost",
        covers: ["location"],
        utterance:
          "Nadia, hold on: which bridge deck, direction, and milepost are you at?"
      },
      {
        id: "brg-safe",
        label: "Stay buckled",
        covers: ["safetyDirective"],
        utterance:
          "Keep your seatbelt buckled, stay inside the car, and turn your hazard flashers on right now!"
      },
      {
        id: "brg-cb",
        label: "Callback & injury",
        covers: ["callback", "hazard"],
        utterance:
          "Give me your callback phone number and confirm whether anyone is injured."
      },
      {
        id: "brg-status",
        label: "Patrol rolling",
        covers: ["dispatch"],
        utterance:
          "Patrol 22 is dispatched to block Northbound Milepost 6. Keep your head against the headrest."
      }
    ],
    unitRoutes: [
      {
        id: "E-14",
        label: "Engine E-14 (Fire)",
        kind: "FIRE",
        dtmfDigit: "1",
        station: STATION_FIRE,
        route: [
          STATION_FIRE,
          { x: 230, y: 240 },
          { x: 350, y: 350 },
          { x: 485, y: 350 }
        ]
      },
      {
        id: "M-07",
        label: "Medic M-07 (EMS)",
        kind: "EMS",
        dtmfDigit: "2",
        station: STATION_EMS,
        route: [
          STATION_EMS,
          { x: 710, y: 265 },
          { x: 590, y: 350 },
          { x: 485, y: 350 }
        ]
      },
      {
        id: "P-22",
        label: "Patrol P-22 (Police)",
        kind: "PATROL",
        dtmfDigit: "3",
        station: STATION_PATROL,
        route: [
          STATION_PATROL,
          { x: 300, y: 455 },
          { x: 410, y: 350 },
          { x: 485, y: 350 }
        ]
      }
    ],
    personaPrompt:
      "You are Nadia Okafor, shaken driver stalled in lane 1 of Northbound Harbor Bridge at Milepost 6, callback 555-0192. You are about to unbuckle and step into fog traffic unless the dispatcher orders you to stay inside with hazards on. Keep replies under 26 words.",
    fallbackReplies: {
      askLocationFirst:
        "Northbound Harbor Bridge right by Milepost 6! My silver sedan is pinned against the fast-lane wall!",
      askLocationAgain:
        "Northbound Harbor Bridge, Milepost 6, just before the steel arch sign!",
      askCallback:
        "It is 555-0192. Please tell me someone is coming to block these lanes!",
      askHazard:
        "My wrist hurts from the wheel, no airbags deployed, but cars cannot see me until the last second in this mist!",
      safetyApplied:
        "Clicking my seatbelt back in, hazards are flashing! Staying inside with both hands off the door handle.",
      safetyNeeded:
        "People keep honking inches away. Should I jump over the divider or stay in the seat?!",
      unsafePushback:
        "I opened the door an inch and a semi nearly clipped it. No way I can step out there!",
      statusWithUnit:
        "Thank goodness police are coming to block the lane. I am keeping my belt locked and watching the mirror.",
      statusWithoutUnit:
        "Is a patrol unit on the bridge yet?! Somebody is going to rear-end me if no cruiser blocks lane one!",
      calmReassure:
        "Okay, hazards are blinking, seatbelt is tight, and I am breathing slow until I see squad lights.",
      dismissivePushback:
        "Cars are going seventy miles an hour past my door. Give me a real instruction!",
      generalPanicked:
        "Another SUV just missed my bumper. Tell me where to hold and who is coming!",
      generalCalming:
        "Belt is locked and flashers are pulsing. I am staying right in the driver seat watching for Patrol 22."
    }
  },
  "lost-child-redwood": {
    id: "lost-child-redwood",
    code: "Missing child · park",
    title: "Missing Child at Redwood Trailhead",
    callerName: "Arthur Pendelton",
    district: "East Redwood Basin",
    primaryUnitId: "P-22",
    secondaryUnitId: "E-14",
    voiceId: "JBFqnCBsd6RMkjVDRZzb-flash_v2_5-1.08_0.50_0.82",
    sttHints:
      "Redwood Park, East Boathouse Trail, Arthur Pendelton, Leo, yellow rain jacket, 555-0163, Patrol 22, Engine 14",
    incidentLabel: "Redwood Park · East Boathouse",
    locationHint: "East Basin · Trail & pond perimeter",
    address: "Redwood Park, East Boathouse Trail",
    addressReadbackRegex: /\bboathouse\s+trail\b/i,
    callbackNumber: "555-0163",
    hazardSummary: "7-year-old boy in yellow rain jacket last seen near pond edge",
    safetyRuleSummary:
      "Hold stationary at last-seen trailhead marker so units locate you",
    incidentPoint: { x: 760, y: 440 },
    openingMonologue:
      "Please someone pick up I turned around for thirty seconds to tie my boot and my seven-year-old grandson Leo vanished off the path and there is a deep duck pond down the slope I am going to start sprinting up the north ridge road right now to look...",
    silencePrompts: [
      "Hello?! Should I run up toward the parking lot or stay here by the trailhead sign?!",
      "Are you still with me?! Every second matters, I cannot hear him calling back!"
    ],
    silencePromptsAfterSafety: [
      "Are you still with me? I am right here at the wooden kiosk watching the path. Any word on patrol?",
      "Hello? Holding steady by the trailhead sign so officers can spot me. Please stay on the line."
    ],
    escalation: {
      atMs: 25_000,
      line: "I cannot just stand here anymore, I am running up the north ridge road toward the parking lot right now!",
      hazardUpdate: "Caller leaving trailhead marker; hold position so patrol finds last-seen point",
      summaryNote: "Caller started leaving the last-seen trailhead before direction to stay put."
    },
    arrivalClosingLine:
      "Wait, Patrol 22 just pulled up at the boathouse gate and the officer has eyes on a yellow jacket by the picnic shelter! He is safe!",
    safetyRegexes: [
      /\b(?:(?:do not|don't|never)\s+(?:(?:ever|even|you|just|try\s+to|go)\s+){0,2}(?:leave|wander|run|sprint|walk away|move|go anywhere|run off|walk off)|stop\s+(?:trying\s+to\s+(?:leave|wander|run|sprint|walk away|move)|leaving|wandering|running|sprinting|walking away|moving))\b/i,
      /\b(stay put|stay there|stay right there|wait at|wait right there|stay where you are|remain at|hold your position|boathouse sign|kiosk)\b/i
    ],
    safetyOrderRegexes: [
      /\b(?:stay|remain|keep|wait|stand|hold|sit)\b[^,;.!?]{0,30}\b(?:put|there|here|still|where you are|position|spot|trailhead|sign|entrance|ground)\b/i,
      /\b(?:do not|don't|never|stop)\b[^,;.!?]{0,25}\b(?:go\w*|leav\w*|mov\w*|look\w*|search\w*|chas\w*|follow\w*|walk\w*|run\w*)\b/i
    ],
    unsafeRegexes: [
      /\b(sprint|run up|leave the trailhead|walk away from the boathouse)\b/i
    ],
    hazardRegexes: [
      /\b(wearing|jacket|coat|look like|how old|direction|pond|water|shirt|sneakers)\b/i
    ],
    quickUtterances: [
      {
        id: "red-loc",
        label: "Ask trailhead",
        covers: ["location"],
        utterance:
          "Arthur, listen: what exact park entrance and trailhead are you standing at?"
      },
      {
        id: "red-safe",
        label: "Hold last-seen",
        covers: ["safetyDirective"],
        utterance:
          "Do not wander off the trailhead! Stay right by the boathouse sign so officers can meet you immediately."
      },
      {
        id: "red-desc",
        label: "Child & callback",
        covers: ["hazard", "callback"],
        utterance:
          "What is Leo wearing, which direction did he head, and what is your callback phone number?"
      },
      {
        id: "red-status",
        label: "Search units",
        covers: ["dispatch"],
        utterance:
          "Patrol 22 and Rescue Engine 14 are closing on East Boathouse Trail now. Keep your phone line open."
      }
    ],
    unitRoutes: [
      {
        id: "E-14",
        label: "Engine E-14 (Rescue)",
        kind: "FIRE",
        dtmfDigit: "1",
        station: STATION_FIRE,
        route: [
          STATION_FIRE,
          { x: 430, y: 185 },
          { x: 610, y: 310 },
          { x: 760, y: 440 }
        ]
      },
      {
        id: "M-07",
        label: "Medic M-07 (EMS)",
        kind: "EMS",
        dtmfDigit: "2",
        station: STATION_EMS,
        route: [
          STATION_EMS,
          { x: 845, y: 310 },
          { x: 760, y: 440 }
        ]
      },
      {
        id: "P-22",
        label: "Patrol P-22 (Police)",
        kind: "PATROL",
        dtmfDigit: "3",
        station: STATION_PATROL,
        route: [
          STATION_PATROL,
          { x: 485, y: 505 },
          { x: 650, y: 440 },
          { x: 760, y: 440 }
        ]
      }
    ],
    personaPrompt:
      "You are Arthur Pendelton, panicked grandfather whose 7-year-old grandson Leo (bright yellow rain jacket, blue sneakers) disappeared 2 minutes ago at Redwood Park, East Boathouse Trail, callback 555-0163. You are about to sprint away from the trailhead unless told to hold your position. Keep replies under 26 words.",
    fallbackReplies: {
      askLocationFirst:
        "Redwood Park, East Boathouse Trail, right next to the wooden map kiosk! He was right beside me!",
      askLocationAgain:
        "East Boathouse Trail inside Redwood Park, fifty yards east of the wooden bridge!",
      askCallback:
        "My cell is 555-0163. Please keep this line open while I watch the path!",
      askHazard:
        "Leo is seven, wearing a bright yellow rain jacket and blue sneakers, last seen walking east toward the pond path!",
      safetyApplied:
        "Alright, I stopped moving! Standing right against the East Boathouse Trail kiosk in a gray coat so officers spot me.",
      safetyNeeded:
        "I feel useless standing still. Should I run toward the parking lot or hold here?!",
      unsafePushback:
        "If I sprint away, officers will not find where Leo was last seen. Tell me if I should hold at the kiosk!",
      statusWithUnit:
        "Thank you for sending units straight to the boathouse. I am staying right at the wooden kiosk waving them in.",
      statusWithoutUnit:
        "Have you alerted police officers yet?! It is getting colder and the pond edge is unfenced!",
      calmReassure:
        "Okay, staying put, deep breath, scanning the yellow trail markers from the kiosk while I wait.",
      dismissivePushback:
        "He is seven years old. Please do not tell me to wait without sending an officer!",
      generalPanicked:
        "I am scanning the brush. Tell me what details you need so patrol knows where to search!",
      generalCalming:
        "I am standing right by the boathouse kiosk keeping my line clear for arriving officers."
    }
  }
};

export const SCENARIO_SUMMARIES: ScenarioSummary[] = (
  Object.values(SCENARIOS) as ScenarioDefinition[]
).map((scenario) => ({
  id: scenario.id,
  code: scenario.code,
  title: scenario.title,
  callerName: scenario.callerName,
  district: scenario.district,
  primaryUnitId: scenario.primaryUnitId,
  secondaryUnitId: scenario.secondaryUnitId,
  sttHints: scenario.sttHints,
  quickUtterances: scenario.quickUtterances.map((item) => ({
    id: item.id,
    label: item.label,
    utterance: item.utterance,
    covers: item.covers
  }))
}));

export function getScenario(id: string | undefined): ScenarioDefinition {
  if (id && id in SCENARIOS) {
    return SCENARIOS[id as ScenarioId];
  }
  return SCENARIOS["grease-fire-oak"];
}

export function voiceForScenario(id: ScenarioId): string {
  return getScenario(id).voiceId;
}

export function selectFallbackReply(
  scenario: ScenarioDefinition,
  intent: DispatcherIntent,
  unlocked: {
    location: boolean;
    callback: boolean;
    hazard: boolean;
    safetyDirective: boolean;
  },
  hasUnitEnRoute: boolean,
  panicLevel: number
): string {
  const r = scenario.fallbackReplies;
  switch (intent) {
    case "ASK_LOCATION":
      return unlocked.location ? r.askLocationAgain : r.askLocationFirst;
    case "ASK_CALLBACK":
      return r.askCallback;
    case "ASK_HAZARD":
      return r.askHazard;
    case "SAFETY_DIRECTIVE":
      return r.safetyApplied;
    case "UNSAFE_DIRECTIVE":
      return r.unsafePushback;
    case "STATUS_UPDATE":
      return hasUnitEnRoute ? r.statusWithUnit : r.statusWithoutUnit;
    case "CALM_REASSURE":
      return unlocked.safetyDirective ? r.calmReassure : r.safetyNeeded;
    case "DISMISSIVE":
      return r.dismissivePushback;
    case "GENERAL":
    default:
      return panicLevel >= 55 ? r.generalPanicked : r.generalCalming;
  }
}
