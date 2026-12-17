import {
  formatElapsedMmSs,
  type DebriefReport,
  type FactKey,
  type ScenarioSummary,
  type SessionMode,
  type SessionSnapshot,
  type SessionStatus,
  type UnitKind
} from "../../shared/protocol";

export interface ChannelCaps {
  manualCutIn: boolean;
  textInput: boolean;
  boardDtmf: boolean;
  pushToTalk: boolean;
}

export type IssueKey =
  | "cut-in"
  | "location"
  | "safetyDirective"
  | "dispatch"
  | "callback"
  | "hazard"
  | "hold-line";

export interface NextActionView {
  issue: IssueKey;
  promptText: string;
  primaryUtterance: {
    id: string;
    label: string;
    utterance: string;
  } | null;
  secondaryUtterances: Array<{
    id: string;
    label: string;
    utterance: string;
  }>;
  actionDigit: "1" | "2" | "3" | null;
  isCaution: boolean;
}

export interface IntakeSlotView {
  key: FactKey;
  label: string;
  unlocked: boolean;
  value: string;
  stamp: string;
  tone: "caution" | "neutral";
  issue: IssueKey | null;
}

export interface LogTurnRow {
  kind: "turn";
  id: string;
  speaker: "caller" | "dispatcher";
  roleTag: "CALLER" | "YOU";
  timestampMs: number;
  timeLabel: string;
  text: string;
  streaming: boolean;
  interrupted: boolean;
  splice: {
    cutAtMs: number;
    cutOffsetLabel: string;
    unspokenText: string | null;
  } | null;
}

export interface LogDtmfRow {
  kind: "dtmf";
  id: string;
  digit: string;
  unitKind: UnitKind | "ALL";
  timestampMs: number;
  timeLabel: string;
  note: string;
}

export type LogRowView = LogTurnRow | LogDtmfRow;

export interface TapeVoiceSpan {
  id: string;
  startMs: number;
  endMs: number;
  estimated: boolean;
}

export interface TapeSpliceMark {
  id: string;
  atMs: number;
  label: string;
}

export interface TapeDispatcherTick {
  id: string;
  atMs: number;
}

export interface TapeDtmfPip {
  id: string;
  digit: string;
  unitKind: UnitKind | "ALL";
  atMs: number;
  rowOffset: 0 | 1;
}

export interface TapeMilestone {
  id: string;
  atMs: number;
  timeLabel: string;
  label: string;
  kind: "cut" | "fact" | "dtmf" | "arrival";
}

export interface TapeView {
  windowMs: number;
  playheadMs: number | null;
  endMs: number | null;
  endLabel: string | null;
  ticks: number[];
  voiceSpans: TapeVoiceSpan[];
  splices: TapeSpliceMark[];
  dispatcherTicks: TapeDispatcherTick[];
  dtmfPips: TapeDtmfPip[];
  milestones: TapeMilestone[];
}

export type UnitVisualState = "standby" | "held" | "en_route" | "on_scene";

export interface UnitKeyView {
  digit: "1" | "2" | "3" | "9";
  id: string;
  roleLabel: string;
  unitKind: UnitKind | "ALL";
  state: UnitVisualState;
  statusLabel: string;
  etaLabel: string | null;
  tone: "caution" | "neutral";
  issue: IssueKey | null;
}

export interface DistressView {
  label: "High" | "Elevated" | "Steady";
  tone: "danger" | "neutral";
}

export interface ClockAnchor {
  startedAtMs: number | null;
  snapshotElapsedMs: number;
  serverNowMs: number | null;
  capturedPerfMs: number;
  lastDisplayMs: number;
}

export interface ClockView {
  displayElapsedMs: number;
  displayLabel: string;
  estimatedServerNowMs: number;
  isRemoteSpeaking: boolean;
}

export interface ProtocolOutcomeView {
  statusLabel: "Protocol met" | "Partial" | "Not met";
  tone: "met" | "partial" | "missed";
}

const INTAKE_META: ReadonlyArray<{ key: FactKey; label: string }> = [
  { key: "location", label: "LOCATION" },
  { key: "safetyDirective", label: "LIFE-SAFETY" },
  { key: "callback", label: "CALLBACK · CONFIRM" },
  { key: "hazard", label: "HAZARD" }
];

const FALLBACK_UNIT_ROLES: Record<
  "1" | "2" | "3" | "9",
  { id: string; role: string; kind: UnitKind | "ALL" }
> = {
  "1": { id: "E-14", role: "Fire", kind: "FIRE" },
  "2": { id: "M-07", role: "EMS", kind: "EMS" },
  "3": { id: "P-22", role: "Patrol", kind: "PATROL" },
  "9": { id: "ALL", role: "All units", kind: "ALL" }
};

function clampMs(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function estimateWordsMs(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1500, words * 380);
}

function inferDigitUnitKind(digit: string): UnitKind | "ALL" {
  switch (digit) {
    case "1":
      return "FIRE";
    case "2":
      return "EMS";
    case "3":
      return "PATROL";
    default:
      return "ALL";
  }
}

export function derivePhase(snapshot: SessionSnapshot): SessionStatus {
  return snapshot.status;
}

export function deriveCaps(mode: SessionMode, sttSupported: boolean): ChannelCaps {
  if (mode === "sim") {
    return {
      manualCutIn: true,
      textInput: true,
      boardDtmf: true,
      pushToTalk: sttSupported
    };
  }
  if (mode === "webrtc") {
    return {
      manualCutIn: false,
      textInput: false,
      boardDtmf: true,
      pushToTalk: false
    };
  }
  return {
    manualCutIn: false,
    textInput: false,
    boardDtmf: false,
    pushToTalk: false
  };
}

export function deriveDistress(panicLevel: number): DistressView {
  if (panicLevel >= 70) {
    return { label: "High", tone: "danger" };
  }
  if (panicLevel >= 40) {
    return { label: "Elevated", tone: "neutral" };
  }
  return { label: "Steady", tone: "neutral" };
}

export function deriveNextAction(
  snapshot: SessionSnapshot,
  scenarios: ScenarioSummary[],
  callerSpeaking: boolean
): NextActionView | null {
  if (snapshot.status !== "ACTIVE") {
    return null;
  }

  const scenarioSummary = scenarios.find((s) => s.id === snapshot.scenarioId);
  const quickUtterances = scenarioSummary?.quickUtterances ?? [];
  const primaryUnitId = scenarioSummary?.primaryUnitId ?? "E-14";
  const primaryUnit = snapshot.units.find((u) => u.id === primaryUnitId);
  const primaryAtStation = !primaryUnit || primaryUnit.status === "STATION";

  let issue: IssueKey = "hold-line";
  if (snapshot.controlTakenAtMs === null && callerSpeaking) {
    issue = "cut-in";
  } else if (!snapshot.facts.location.unlocked) {
    issue = "location";
  } else if (!snapshot.facts.safetyDirective.unlocked) {
    issue = "safetyDirective";
  } else if (primaryAtStation) {
    issue = "dispatch";
  } else if (!snapshot.facts.callback.unlocked) {
    issue = "callback";
  } else if (!snapshot.facts.hazard.unlocked) {
    issue = "hazard";
  }

  const findUtteranceFor = (target: FactKey | "dispatch") =>
    quickUtterances.find((u) => u.covers?.includes(target)) ?? null;

  if (issue === "cut-in") {
    return {
      issue,
      promptText:
        "Interrupt the opening monologue (press Space) to take control of the call.",
      primaryUtterance: null,
      secondaryUtterances: quickUtterances,
      actionDigit: null,
      isCaution: true
    };
  }

  if (issue === "dispatch") {
    const digit = primaryUnit?.dtmfDigit ?? "1";
    const statusUtterance = findUtteranceFor("dispatch");
    return {
      issue,
      promptText: `Dispatch primary unit ${primaryUnitId} quietly: press key ${digit}.`,
      primaryUtterance: statusUtterance,
      secondaryUtterances: quickUtterances.filter(
        (u) => u.id !== statusUtterance?.id
      ),
      actionDigit: digit,
      isCaution: true
    };
  }

  if (issue === "hold-line") {
    return {
      issue,
      promptText: `Protocol checks complete. Hold the line until ${primaryUnitId} reaches the scene.`,
      primaryUtterance: null,
      secondaryUtterances: quickUtterances,
      actionDigit: null,
      isCaution: false
    };
  }

  const matched = findUtteranceFor(issue);
  const secondaryUtterances = quickUtterances.filter(
    (u) => u.id !== matched?.id
  );

  const fallbackPrompt =
    issue === "location"
      ? "Confirm the exact street address or milepost."
      : issue === "safetyDirective"
        ? "Give the immediate life-safety instruction."
        : issue === "callback"
          ? "Confirm the caller's callback phone number."
          : "Ask about immediate hazards and injuries.";

  return {
    issue,
    promptText: matched ? matched.utterance : fallbackPrompt,
    primaryUtterance: matched,
    secondaryUtterances,
    actionDigit: null,
    isCaution: true
  };
}

export function deriveIntake(
  snapshot: SessionSnapshot,
  activeIssue: IssueKey | null
): IntakeSlotView[] {
  return INTAKE_META.map(({ key, label }) => {
    const fact = snapshot.facts[key];
    if (snapshot.status === "IDLE") {
      return {
        key,
        label,
        unlocked: false,
        value: "",
        stamp: "",
        tone: "neutral",
        issue: null
      };
    }

    const isCaution =
      snapshot.status === "ACTIVE" && activeIssue !== null && activeIssue === key;

    if (fact.unlocked && fact.value) {
      const tsLabel =
        fact.unlockedAtMs !== null
          ? formatElapsedMmSs(fact.unlockedAtMs)
          : "00:00";
      const displayValue =
        key === "location" ? snapshot.incidentLabel : fact.value;
      return {
        key,
        label,
        unlocked: true,
        value: displayValue,
        stamp: key === "location" ? `from caller ${tsLabel}` : tsLabel,
        tone: "neutral",
        issue: null
      };
    }

    return {
      key,
      label,
      unlocked: false,
      value: "Pending confirmation",
      stamp: "--:--",
      tone: isCaution ? "caution" : "neutral",
      issue: isCaution ? key : null
    };
  });
}

export function deriveLogRows(
  snapshot: SessionSnapshot,
  liveCallerTurn?: { turnId: string; text: string } | null
): LogRowView[] {
  const rows: LogRowView[] = [];
  const locationLocked = snapshot.facts.location.unlocked;

  for (const entry of snapshot.transcript) {
    if (entry.speaker === "system") {
      const digit = entry.dtmfDigit ?? "1";
      const unitTarget =
        digit === "1"
          ? "E-14"
          : digit === "2"
            ? "M-07"
            : digit === "3"
              ? "P-22"
              : "All units";
      const note = locationLocked
        ? snapshot.incidentLabel.length > 20
          ? `${unitTarget} dispatched · voice line open`
          : `${unitTarget} dispatched · ${snapshot.incidentLabel} · voice line open`
        : `${unitTarget} staged · need address · voice line open`;

      rows.push({
        kind: "dtmf",
        id: entry.id,
        digit,
        unitKind: inferDigitUnitKind(digit),
        timestampMs: entry.timestampMs,
        timeLabel: formatElapsedMmSs(entry.timestampMs),
        note
      });
      continue;
    }

    const rawText =
      liveCallerTurn &&
      liveCallerTurn.turnId === entry.id &&
      !entry.interrupted &&
      liveCallerTurn.text.length > entry.text.length
        ? liveCallerTurn.text
        : entry.text;

    let displayText = rawText;
    let splice: LogTurnRow["splice"] = null;

    if (entry.speaker === "caller" && entry.interrupted) {
      const trimmed = rawText.trimEnd().replace(/[\u2014-]+$/, "").trimEnd();
      displayText =
        trimmed.length === 0
          ? "..."
          : trimmed.endsWith("...")
            ? trimmed
            : `${trimmed}...`;
      const cutAtMs =
        entry.interruptedAtMs ??
        entry.timestampMs + (entry.interruptedAfterMs ?? 0);
      const cutSeconds =
        typeof entry.interruptedAfterMs === "number"
          ? entry.interruptedAfterMs / 1000
          : cutAtMs / 1000;
      splice = {
        cutAtMs,
        cutOffsetLabel: `CUT +${cutSeconds.toFixed(1)}s`,
        unspokenText: entry.unspokenText?.trim() || null
      };
    }

    rows.push({
      kind: "turn",
      id: entry.id,
      speaker: entry.speaker,
      roleTag: entry.speaker === "caller" ? "CALLER" : "YOU",
      timestampMs: entry.timestampMs,
      timeLabel: formatElapsedMmSs(entry.timestampMs),
      text: displayText,
      streaming: Boolean(entry.streaming),
      interrupted: entry.interrupted,
      splice
    });
  }

  return rows;
}

export function deriveTape(
  snapshot: SessionSnapshot,
  displayElapsedMs: number
): TapeView {
  if (snapshot.status === "IDLE") {
    return {
      windowMs: 90_000,
      playheadMs: null,
      endMs: null,
      endLabel: null,
      ticks: [0],
      voiceSpans: [],
      splices: [],
      dispatcherTicks: [],
      dtmfPips: [],
      milestones: []
    };
  }

  const isCompleted = snapshot.status === "COMPLETED";
  const rawVoiceEnds: number[] = [];
  for (const t of snapshot.transcript) {
    if (t.speaker !== "caller") continue;
    if (t.interrupted) {
      rawVoiceEnds.push(
        t.interruptedAtMs ?? t.timestampMs + (t.interruptedAfterMs ?? 0)
      );
    } else if (typeof t.audioEndMs === "number") {
      rawVoiceEnds.push(t.audioEndMs);
    } else if (t.streaming) {
      rawVoiceEnds.push(Math.max(t.timestampMs + 450, displayElapsedMs));
    } else {
      rawVoiceEnds.push(t.timestampMs + estimateWordsMs(t.text));
    }
  }

  const lastSpanEnd = Math.max(
    displayElapsedMs,
    snapshot.elapsedMs,
    ...rawVoiceEnds,
    ...snapshot.dtmfLog.map((d) => d.timestampMs)
  );

  let windowMs: number;
  let ticks: number[];

  if (isCompleted) {
    windowMs = Math.max(15_000, Math.ceil(lastSpanEnd * 1.05));
    const stepMs = windowMs <= 75_000 ? 15_000 : windowMs <= 160_000 ? 30_000 : 60_000;
    ticks = [];
    for (let ms = 0; ms <= windowMs; ms += stepMs) {
      ticks.push(ms);
    }
    if ((ticks[ticks.length - 1] ?? 0) < windowMs - 3000) {
      ticks.push(windowMs);
    }
  } else {
    windowMs =
      lastSpanEnd <= 80_000 ? 90_000 : lastSpanEnd <= 170_000 ? 180_000 : 300_000;
    const stepMs =
      windowMs === 90_000 ? 15_000 : windowMs === 180_000 ? 30_000 : 60_000;
    ticks = [];
    for (let ms = 0; ms <= windowMs; ms += stepMs) {
      ticks.push(ms);
    }
  }

  const voiceSpans: TapeVoiceSpan[] = [];
  const splices: TapeSpliceMark[] = [];
  const dispatcherTicks: TapeDispatcherTick[] = [];

  for (let idx = 0; idx < snapshot.transcript.length; idx++) {
    const entry = snapshot.transcript[idx]!;
    if (entry.speaker === "dispatcher") {
      dispatcherTicks.push({
        id: entry.id,
        atMs: clampMs(entry.timestampMs, 0, windowMs)
      });
      continue;
    }

    if (entry.speaker !== "caller") continue;

    const startMs = clampMs(entry.timestampMs, 0, windowMs);
    let endMs: number;
    let estimated: boolean;

    // Cap estimated caller span before the next speech event
    const nextVoiceEntry = snapshot.transcript
      .slice(idx + 1)
      .find((later) => later.speaker === "caller" || later.speaker === "dispatcher");
    const nextCapMs = nextVoiceEntry ? Math.max(startMs + 450, nextVoiceEntry.timestampMs - 250) : windowMs;

    if (entry.interrupted) {
      const cutAtMs =
        entry.interruptedAtMs ??
        entry.timestampMs + (entry.interruptedAfterMs ?? 0);
      endMs = clampMs(Math.max(startMs + 450, cutAtMs), 0, windowMs);
      estimated = false;
      const cutOffsetSec =
        typeof entry.interruptedAfterMs === "number"
          ? entry.interruptedAfterMs / 1000
          : cutAtMs / 1000;
      splices.push({
        id: `splice-${entry.id}`,
        atMs: clampMs(cutAtMs, 0, windowMs),
        label: `CUT +${cutOffsetSec.toFixed(1)}s`
      });
    } else if (typeof entry.audioEndMs === "number") {
      endMs = clampMs(Math.max(startMs + 450, entry.audioEndMs), 0, nextCapMs);
      estimated = Boolean(entry.audioEndEstimated);
    } else if (entry.streaming) {
      endMs = clampMs(Math.max(startMs + 450, displayElapsedMs), 0, nextCapMs);
      estimated = true;
    } else {
      endMs = clampMs(startMs + estimateWordsMs(entry.text), 0, nextCapMs);
      estimated = true;
    }

    voiceSpans.push({
      id: entry.id,
      startMs,
      endMs,
      estimated
    });
  }

  const dtmfPips: TapeDtmfPip[] = [];
  let prevAtMs = -Infinity;
  let prevOffset: 0 | 1 = 0;

  for (let i = 0; i < snapshot.dtmfLog.length; i++) {
    const ev = snapshot.dtmfLog[i];
    if (!ev) continue;
    const atMs = clampMs(ev.timestampMs, 0, windowMs);
    const tooClose = atMs - prevAtMs < windowMs * 0.015;
    const rowOffset: 0 | 1 = tooClose ? (prevOffset === 0 ? 1 : 0) : 0;
    dtmfPips.push({
      id: `pip-${i}-${ev.digit}`,
      digit: ev.digit,
      unitKind: inferDigitUnitKind(ev.digit),
      atMs,
      rowOffset
    });
    prevAtMs = atMs;
    prevOffset = rowOffset;
  }

  const milestones: TapeMilestone[] = [];
  for (const s of splices) {
    milestones.push({
      id: s.id,
      atMs: s.atMs,
      timeLabel: formatElapsedMmSs(s.atMs),
      label: s.label,
      kind: "cut"
    });
  }
  const factLabels: Array<[FactKey, string]> = [
    ["location", "Location locked"],
    ["safetyDirective", "Safety directive"],
    ["callback", "Callback confirmed"],
    ["hazard", "Hazard logged"]
  ];
  for (const [key, label] of factLabels) {
    const f = snapshot.facts[key];
    if (f.unlocked && f.unlockedAtMs !== null) {
      milestones.push({
        id: `m-fact-${key}`,
        atMs: clampMs(f.unlockedAtMs, 0, windowMs),
        timeLabel: formatElapsedMmSs(f.unlockedAtMs),
        label,
        kind: "fact"
      });
    }
  }
  for (let i = 0; i < snapshot.dtmfLog.length; i++) {
    const d = snapshot.dtmfLog[i];
    if (!d) continue;
    milestones.push({
      id: `m-dtmf-${i}`,
      atMs: clampMs(d.timestampMs, 0, windowMs),
      timeLabel: formatElapsedMmSs(d.timestampMs),
      label: `DTMF ${d.digit} ${d.unitLabel}`,
      kind: "dtmf"
    });
  }
  for (const u of snapshot.units) {
    if (u.arrivedAtMs !== null) {
      milestones.push({
        id: `m-arr-${u.id}`,
        atMs: clampMs(u.arrivedAtMs, 0, windowMs),
        timeLabel: formatElapsedMmSs(u.arrivedAtMs),
        label: `${u.id} on scene`,
        kind: "arrival"
      });
    }
  }
  milestones.sort((a, b) => a.atMs - b.atMs);

  return {
    windowMs,
    playheadMs: isCompleted ? null : clampMs(displayElapsedMs, 0, windowMs),
    endMs: isCompleted ? clampMs(snapshot.elapsedMs, 0, windowMs) : null,
    endLabel: isCompleted ? `END ${formatElapsedMmSs(snapshot.elapsedMs)}` : null,
    ticks,
    voiceSpans,
    splices,
    dispatcherTicks,
    dtmfPips,
    milestones
  };
}

export function deriveUnitKeys(
  snapshot: SessionSnapshot,
  activeIssue: IssueKey | null,
  scenarios?: ScenarioSummary[]
): UnitKeyView[] {
  const digits: Array<"1" | "2" | "3" | "9"> = ["1", "2", "3", "9"];
  const locationLocked = snapshot.facts.location.unlocked;
  const primaryUnitId =
    scenarios?.find((s) => s.id === snapshot.scenarioId)?.primaryUnitId ??
    "E-14";

  return digits.map((digit) => {
    const fallback = FALLBACK_UNIT_ROLES[digit];
    if (digit === "9") {
      // Keep ALL on standby until every unit leaves station; otherwise report slowest active state
      const allOut =
        snapshot.units.length > 0 &&
        snapshot.units.every((u) => u.status !== "STATION");
      if (!allOut) {
        return {
          digit: "9",
          id: "ALL",
          roleLabel: "All units",
          unitKind: "ALL",
          state: "standby",
          statusLabel: "standby",
          etaLabel: null,
          tone: "neutral",
          issue: null
        };
      }

      const anyEnRoute = snapshot.units.some((u) => u.status === "EN_ROUTE");
      if (anyEnRoute && !locationLocked) {
        return {
          digit: "9",
          id: "ALL",
          roleLabel: "All units",
          unitKind: "ALL",
          state: "held",
          statusLabel: "held",
          etaLabel: null,
          tone: "neutral",
          issue: null
        };
      }
      if (anyEnRoute) {
        return {
          digit: "9",
          id: "ALL",
          roleLabel: "All units",
          unitKind: "ALL",
          state: "en_route",
          statusLabel: "en route",
          etaLabel: null,
          tone: "neutral",
          issue: null
        };
      }
      return {
        digit: "9",
        id: "ALL",
        roleLabel: "All units",
        unitKind: "ALL",
        state: "on_scene",
        statusLabel: "on scene",
        etaLabel: null,
        tone: "neutral",
        issue: null
      };
    }

    const unit = snapshot.units.find((u) => u.dtmfDigit === digit);
    if (!unit) {
      return {
        digit,
        id: fallback.id,
        roleLabel: fallback.role,
        unitKind: fallback.kind,
        state: "standby",
        statusLabel: "standby",
        etaLabel: null,
        tone: "neutral",
        issue: null
      };
    }

    if (unit.status === "ON_SCENE") {
      return {
        digit,
        id: unit.id,
        roleLabel: fallback.role,
        unitKind: unit.kind,
        state: "on_scene",
        statusLabel: "on scene",
        etaLabel: null,
        tone: "neutral",
        issue: null
      };
    }

    if (unit.status === "EN_ROUTE") {
      if (!locationLocked) {
        const isHeldIssue =
          snapshot.status === "ACTIVE" && activeIssue === "location";
        return {
          digit,
          id: unit.id,
          roleLabel: fallback.role,
          unitKind: unit.kind,
          state: "held",
          statusLabel: "held",
          etaLabel: null,
          tone: isHeldIssue ? "caution" : "neutral",
          issue: isHeldIssue ? "location" : null
        };
      }

      const etaText = unit.etaSeconds !== null ? `${unit.etaSeconds}s` : "--";
      return {
        digit,
        id: unit.id,
        roleLabel: fallback.role,
        unitKind: unit.kind,
        state: "en_route",
        statusLabel: `en route · ${etaText}`,
        etaLabel: etaText,
        tone: "neutral",
        issue: null
      };
    }

    const isDispatchIssue =
      snapshot.status === "ACTIVE" &&
      activeIssue === "dispatch" &&
      unit.id === primaryUnitId;

    return {
      digit,
      id: unit.id,
      roleLabel: fallback.role,
      unitKind: unit.kind,
      state: "standby",
      statusLabel: "standby",
      etaLabel: null,
      tone: isDispatchIssue ? "caution" : "neutral",
      issue: isDispatchIssue ? "dispatch" : null
    };
  });
}

export function deriveClock(
  snapshot: SessionSnapshot,
  nowPerfMs: number,
  anchor: ClockAnchor | null
): ClockView {
  if (snapshot.status === "IDLE") {
    return {
      displayElapsedMs: 0,
      displayLabel: "00:00",
      estimatedServerNowMs: snapshot.serverNowMs ?? 0,
      isRemoteSpeaking: false
    };
  }

  if (snapshot.status === "COMPLETED") {
    const finalMs = snapshot.elapsedMs;
    const serverEst =
      snapshot.serverNowMs ?? (snapshot.startedAtMs ?? 0) + finalMs;
    return {
      displayElapsedMs: finalMs,
      displayLabel: formatElapsedMmSs(finalMs),
      estimatedServerNowMs: serverEst,
      isRemoteSpeaking: false
    };
  }

  const sameCall = anchor && anchor.startedAtMs === snapshot.startedAtMs;
  const deltaMs = sameCall
    ? Math.max(0, nowPerfMs - anchor.capturedPerfMs)
    : 0;
  const baseElapsed = sameCall
    ? Math.max(snapshot.elapsedMs, anchor.snapshotElapsedMs)
    : snapshot.elapsedMs;
  const rawDisplayMs = baseElapsed + deltaMs;
  const displayElapsedMs = sameCall
    ? Math.max(anchor.lastDisplayMs, rawDisplayMs)
    : rawDisplayMs;

  const estimatedServerNowMs =
    typeof snapshot.serverNowMs === "number"
      ? snapshot.serverNowMs + deltaMs
      : typeof snapshot.startedAtMs === "number"
        ? snapshot.startedAtMs + displayElapsedMs
        : displayElapsedMs;

  const isRemoteSpeaking =
    snapshot.speakingUntilMs !== null &&
    estimatedServerNowMs < snapshot.speakingUntilMs;

  return {
    displayElapsedMs,
    displayLabel: formatElapsedMmSs(displayElapsedMs),
    estimatedServerNowMs,
    isRemoteSpeaking
  };
}

export function deriveProtocolOutcome(
  debrief: DebriefReport | null
): ProtocolOutcomeView {
  if (!debrief) {
    return { statusLabel: "Not met", tone: "missed" };
  }
  if (debrief.totalScore >= 85) {
    return { statusLabel: "Protocol met", tone: "met" };
  }
  if (debrief.totalScore >= 60) {
    return { statusLabel: "Partial", tone: "partial" };
  }
  return { statusLabel: "Not met", tone: "missed" };
}

export function formatDebriefMarkdown(snapshot: SessionSnapshot): string {
  const outcome = deriveProtocolOutcome(snapshot.debrief);
  const tape = deriveTape(snapshot, snapshot.elapsedMs);
  const rows = deriveLogRows(snapshot);
  const scoreLine = snapshot.debrief
    ? `${snapshot.debrief.totalScore}/100 (${outcome.statusLabel})`
    : "Incomplete";

  const lines: string[] = [
    `# Hold the Line: Training Debrief Report`,
    ``,
    `- **Scenario:** ${snapshot.scenarioCode} (${snapshot.scenarioTitle})`,
    `- **Caller:** ${snapshot.callerName}`,
    `- **Channel Mode:** ${snapshot.mode.toUpperCase()}`,
    `- **Duration:** ${formatElapsedMmSs(snapshot.elapsedMs)}`,
    `- **Score:** ${scoreLine}`,
    `- **Completion:** ${(snapshot.completionReason ?? "COMPLETED").replace(/_/g, " ")}`,
    ``,
    `> Training simulation only: synthetic scenario data, not a live emergency record.`,
    ``
  ];

  if (snapshot.debrief) {
    lines.push(
      `## Rubric Breakdown`,
      ``,
      `| Criterion | Score | Timecode | Evidence |`,
      `| --- | --- | --- | --- |`
    );
    for (const item of snapshot.debrief.items) {
      const ts =
        typeof item.timestampMs === "number"
          ? formatElapsedMmSs(item.timestampMs)
          : item.timestampLabel;
      lines.push(
        `| ${item.label} | ${item.score}/${item.maxScore} | ${ts} | ${item.evidence.replace(/\|/g, "/")} |`
      );
    }
    lines.push(``);
  }

  if (tape.milestones.length > 0) {
    lines.push(`## Timeline`);
    for (const m of tape.milestones) {
      lines.push(`- \`${m.timeLabel}\`: ${m.label}`);
    }
    lines.push(``);
  }

  lines.push(`## Time-Coded Voice Log`);
  for (const row of rows) {
    if (row.kind === "dtmf") {
      lines.push(`- \`${row.timeLabel}\` **[DTMF ${row.digit}]** ${row.note}`);
      continue;
    }
    if (row.splice) {
      lines.push(
        `- \`${row.timeLabel}\` **${row.roleTag}:** ${row.text} **[${row.splice.cutOffsetLabel}]**`
      );
      if (row.splice.unspokenText) {
        lines.push(`  - *Unspoken remainder:* ${row.splice.unspokenText}`);
      }
    } else {
      lines.push(`- \`${row.timeLabel}\` **${row.roleTag}:** ${row.text}`);
    }
  }
  lines.push(``);
  return lines.join("\n");
}
