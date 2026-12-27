export type ScenarioId =
  | "grease-fire-oak"
  | "bridge-collision-harbor"
  | "lost-child-redwood";

export type UnitId = "E-14" | "M-07" | "P-22";

export type UnitKind = "FIRE" | "EMS" | "PATROL";

export type UnitStatus = "STATION" | "EN_ROUTE" | "ON_SCENE";

export type SessionMode = "sim" | "pstn" | "webrtc" | "outbound";

export type SessionStatus = "IDLE" | "ACTIVE" | "COMPLETED";

export type CompletionReason =
  | "UNITS_ON_SCENE"
  | "IDLE_TIMEOUT"
  | "MAX_DURATION"
  | "MANUAL_END";

export type DispatcherIntent =
  | "ASK_LOCATION"
  | "ASK_CALLBACK"
  | "SAFETY_DIRECTIVE"
  | "UNSAFE_DIRECTIVE"
  | "CALM_REASSURE"
  | "ASK_HAZARD"
  | "STATUS_UPDATE"
  | "DISMISSIVE"
  | "GENERAL";

export type FactKey = "location" | "callback" | "hazard" | "safetyDirective";

export interface FactStatus {
  unlocked: boolean;
  label: string;
  value: string | null;
  unlockedAtMs: number | null;
  evidenceQuote: string | null;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface UnitState {
  id: UnitId;
  label: string;
  kind: UnitKind;
  dtmfDigit: "1" | "2" | "3";
  status: UnitStatus;
  progress: number;
  etaSeconds: number | null;
  dispatchedAtMs: number | null;
  arrivedAtMs: number | null;
  releasedAtMs?: number | null;
  releasedFromProgress?: number;
  x: number;
  y: number;
  stationX: number;
  stationY: number;
  route: Point2D[];
}

export interface TranscriptEntry {
  id: string;
  speaker: "caller" | "dispatcher" | "system";
  text: string;
  timestampMs: number;
  interrupted: boolean;
  interruptedAfterMs?: number;
  interruptedAtMs?: number;
  unspokenText?: string;
  audioEndMs?: number;
  audioEndEstimated?: boolean;
  dtmfDigit?: string;
  streaming?: boolean;
}

export interface DtmfEvent {
  digit: string;
  unitLabel: string;
  timestampMs: number;
  note: string;
}

export interface RubricItem {
  id: string;
  label: string;
  score: number;
  maxScore: number;
  passed: boolean;
  timestampMs?: number | null;
  timestampLabel: string;
  evidence: string;
}

export interface DebriefReport {
  totalScore: number;
  grade: "S" | "A" | "B" | "C";
  summary: string;
  durationMs: number;
  completionReason: CompletionReason;
  escalatedAtMs?: number | null;
  medianLatencyMs?: number | null;
  p90LatencyMs?: number | null;
  items: RubricItem[];
}

export interface ScenarioSummary {
  id: ScenarioId;
  code: string;
  title: string;
  callerName: string;
  district: string;
  primaryUnitId: UnitId;
  secondaryUnitId: UnitId;
  sttHints: string;
  quickUtterances: Array<{
    id: string;
    label: string;
    utterance: string;
    covers?: Array<FactKey | "dispatch">;
  }>;
}

export interface SessionSnapshot {
  boardId: string;
  linkCode: string;
  scenarioId: ScenarioId;
  scenarioCode: string;
  scenarioTitle: string;
  callerName: string;
  status: SessionStatus;
  mode: SessionMode;
  startedAtMs: number | null;
  lastActivityAtMs: number | null;
  speakingUntilMs: number | null;
  pendingEndAtMs: number | null;
  elapsedMs: number;
  serverNowMs?: number;
  panicLevel: number;
  controlTakenAtMs: number | null;
  interruptCount: number;
  silencePromptsSent: number;
  llmTurnCount: number;
  lastTurnInterruptedWithoutPrompt: boolean;
  facts: Record<FactKey, FactStatus>;
  units: UnitState[];
  dtmfLog: DtmfEvent[];
  transcript: TranscriptEntry[];
  debrief: DebriefReport | null;
  activeCallerTurnId: string | null;
  incidentLabel: string;
  locationHint: string;
  incidentPoint: Point2D;
  completionReason: CompletionReason | null;
  escalatedAtMs?: number | null;
  sirenPlayed?: boolean;
  turnLatenciesMs?: number[];
}

export interface ConversationRelaySetupMessage {
  type: "setup";
  sessionId: string;
  accountSid: string;
  parentCallSid?: string;
  callSid: string;
  from: string;
  to: string;
  customParameters?: Record<string, string>;
}

export interface ConversationRelayPromptMessage {
  type: "prompt";
  voicePrompt: string;
  last: boolean;
  lang?: string;
  confidence?: number;
}

export interface ConversationRelayInterruptMessage {
  type: "interrupt";
  utteranceUntilInterrupt?: string;
  durationUntilInterruptMs?: number;
  durationUntilInterrupt?: number;
}

export interface ConversationRelayDtmfMessage {
  type: "dtmf";
  digit: string;
}

export interface ConversationRelayErrorMessage {
  type: "error";
  description?: string;
}

/** Sent when the TwiML asks for `speaker-events`. Twilio does not document the shape of `value`. */
export interface ConversationRelayInfoMessage {
  type: "info";
  name?: string;
  value?: unknown;
}

export type ConversationRelayInboundMessage =
  | ConversationRelayInfoMessage
  | ConversationRelaySetupMessage
  | ConversationRelayPromptMessage
  | ConversationRelayInterruptMessage
  | ConversationRelayDtmfMessage
  | ConversationRelayErrorMessage;

export interface ConversationRelayTextMessage {
  type: "text";
  token: string;
  last?: boolean;
  /**
   * Overrides the TwiML setting, and `true` would also let keypad tones cut the
   * caller off. Leave it out to keep speech-only barge-in.
   */
  interruptible?: false;
}

export interface ConversationRelayPlayMessage {
  type: "play";
  source: string;
  loop?: number;
  preemptible?: boolean;
  interruptible?: false;
}

export interface ConversationRelayEndMessage {
  type: "end";
  handoffData?: string;
}

export type ConversationRelayOutboundMessage =
  | ConversationRelayTextMessage
  | ConversationRelayPlayMessage
  | ConversationRelayEndMessage;

export type BoardInboundMessage =
  | { type: "sync" }
  | { type: "select_scenario"; scenarioId: ScenarioId }
  | { type: "reset"; scenarioId?: ScenarioId }
  | { type: "end_call" };

export type BoardOutboundMessage =
  | { type: "snapshot"; snapshot: SessionSnapshot }
  | {
      type: "caller_speech";
      turnId: string;
      text: string;
      panicLevel: number;
      done: boolean;
    }
  | { type: "error"; message: string };

export interface ConfigStatusResponse {
  simulatorReady: boolean;
  pstnConfigured: boolean;
  webrtcConfigured: boolean;
  outboundEnabled: boolean;
  killSwitchActive: boolean;
  scenarios: ScenarioSummary[];
}

export function formatElapsedMmSs(ms: number): string {
  const safeSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(safeSeconds / 60);
  const seconds = safeSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}
