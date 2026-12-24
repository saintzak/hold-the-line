import { Suspense, lazy, useEffect, useRef, useState } from "react";
import type { ScenarioId, SessionSnapshot } from "../shared/protocol";
import { useCallClock } from "./hooks/useCallClock";
import { useHotkeys } from "./hooks/useHotkeys";
import {
  LocalConversationRelaySimulator,
  type SimulatorStatus
} from "./lib/simulator-relay";
import { useBoardSocket } from "./net/boardSocket";
import {
  sendWebRtcDigit,
  startTwilioWebRtcCall,
  triggerTwilioOutbound,
  type VoiceCallLike,
  type VoiceDeviceLike
} from "./net/channels";
import {
  deriveCaps,
  deriveDistress,
  deriveIntake,
  deriveLogRows,
  deriveNextAction,
  derivePhase,
  deriveTape,
  deriveUnitKeys
} from "./state/derive";
import { ActiveDesk } from "./ui/ActiveDesk";
import { Console } from "./ui/Console";
import { IntakeStrip } from "./ui/IntakeStrip";
import { LineQueue, type IdleChannelMode } from "./ui/LineQueue";
import { CadMap } from "./ui/Map";
import { ReviewSheet } from "./ui/ReviewSheet";
import { SignalTape } from "./ui/SignalTape";

const LazyFixtureSheet = import.meta.env.DEV
  ? lazy(() => import("./dev/FixtureSheet"))
  : null;

const FALLBACK_SNAPSHOT: SessionSnapshot = {
  boardId: "local-init-pending",
  linkCode: "000000",
  scenarioId: "grease-fire-oak",
  scenarioCode: "Kitchen fire",
  scenarioTitle: "Apartment Kitchen Grease Fire",
  callerName: "Devon Kowalski",
  status: "IDLE",
  mode: "sim",
  startedAtMs: null,
  lastActivityAtMs: null,
  speakingUntilMs: null,
  pendingEndAtMs: null,
  elapsedMs: 0,
  panicLevel: 88,
  controlTakenAtMs: null,
  interruptCount: 0,
  silencePromptsSent: 0,
  llmTurnCount: 0,
  lastTurnInterruptedWithoutPrompt: false,
  facts: {
    location: {
      unlocked: false,
      label: "Exact Location",
      value: null,
      unlockedAtMs: null,
      evidenceQuote: null
    },
    callback: {
      unlocked: false,
      label: "Callback Number",
      value: null,
      unlockedAtMs: null,
      evidenceQuote: null
    },
    hazard: {
      unlocked: false,
      label: "Hazard & Description",
      value: null,
      unlockedAtMs: null,
      evidenceQuote: null
    },
    safetyDirective: {
      unlocked: false,
      label: "Life-Safety Directive",
      value: null,
      unlockedAtMs: null,
      evidenceQuote: null
    }
  },
  units: [],
  dtmfLog: [],
  transcript: [],
  debrief: null,
  activeCallerTurnId: null,
  incidentLabel: "418 Oak St · Apt 4B",
  locationHint: "North Oak Corridor",
  incidentPoint: { x: 610, y: 245 },
  completionReason: null
};

const SCENARIO_ORDER: ScenarioId[] = [
  "grease-fire-oak",
  "bridge-collision-harbor",
  "lost-child-redwood"
];

export const JUDGE_CODE_STORAGE_KEY = "htl_judge_access_code";

function readBootstrapQueryCode(): string | null {
  if (typeof window === "undefined") return null;
  const code = new URLSearchParams(window.location.search).get("code")?.trim();
  return code || null;
}

function LiveConsole() {
  const simRef = useRef<LocalConversationRelaySimulator | null>(null);
  const webrtcDeviceRef = useRef<VoiceDeviceLike | null>(null);
  const webrtcCallRef = useRef<VoiceCallLike | null>(null);
  const phaseRef = useRef<"IDLE" | "ACTIVE" | "COMPLETED">("IDLE");

  const bootstrapCodeRef = useRef<string | null>(readBootstrapQueryCode());
  const userPickedModeRef = useRef(bootstrapCodeRef.current !== null);
  const [idleMode, setIdleMode] = useState<IdleChannelMode>(() => {
    if (bootstrapCodeRef.current) {
      try {
        window.localStorage.setItem(
          JUDGE_CODE_STORAGE_KEY,
          bootstrapCodeRef.current
        );
      } catch {
        // Ignore restricted storage
      }
      return "webrtc";
    }
    return "sim";
  });
  const [channelMessage, setChannelMessage] = useState<string | null>(null);
  const [webrtcBusy, setWebrtcBusy] = useState(false);
  const [simStatus, setSimStatus] = useState<SimulatorStatus>({
    connected: false,
    callerSpeaking: false,
    ttsSupported: true,
    sttSupported: false,
    micListening: false,
    muted: false
  });

  useEffect(() => {
    const code = bootstrapCodeRef.current;
    if (!code || typeof window === "undefined") return;
    bootstrapCodeRef.current = null;
    const url = new URL(window.location.href);
    url.searchParams.delete("code");
    window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
  }, []);

  const {
    config,
    snapshot,
    linkState,
    liveCallerTurn,
    boardError,
    clearBoardError,
    sendCommand,
    clearLiveCallerTurn
  } = useBoardSocket(FALLBACK_SNAPSHOT, (panicLevel) => {
    simRef.current?.setPanicLevel(panicLevel);
  });

  useEffect(() => {
    if (
      !userPickedModeRef.current &&
      config?.pstnConfigured &&
      !config.killSwitchActive
    ) {
      setIdleMode("pstn");
    }
  }, [config]);

  function handleSelectMode(next: IdleChannelMode) {
    userPickedModeRef.current = true;
    setChannelMessage(null);
    clearBoardError();
    if (
      next === "sim" &&
      phaseRef.current === "IDLE" &&
      snapshot.mode !== "sim"
    ) {
      sendCommand({ type: "reset", scenarioId: snapshot.scenarioId });
    }
    setIdleMode(next);
  }

  useEffect(() => {
    const sim = new LocalConversationRelaySimulator(
      (nextStatus) => setSimStatus(nextStatus),
      () => clearLiveCallerTurn(),
      (msg) => setChannelMessage(msg)
    );
    simRef.current = sim;

    return () => {
      sim.disconnect(false);
      webrtcCallRef.current?.disconnect?.();
      webrtcDeviceRef.current?.destroy();
    };
  }, [clearLiveCallerTurn]);

  const clock = useCallClock(snapshot);
  const phase = derivePhase(snapshot);
  phaseRef.current = phase;
  const caps = deriveCaps(snapshot.mode, simStatus.sttSupported);
  const scenarios = config?.scenarios ?? [];

  const callerSpeaking =
    snapshot.mode === "sim"
      ? simStatus.callerSpeaking || liveCallerTurn !== null
      : clock.isRemoteSpeaking || liveCallerTurn !== null;

  const nextAction = deriveNextAction(snapshot, scenarios, callerSpeaking);
  const activeIssue = nextAction?.isCaution ? nextAction.issue : null;
  const intakeSlots = deriveIntake(snapshot, activeIssue);
  const logRows = deriveLogRows(snapshot, liveCallerTurn);
  const tape = deriveTape(snapshot, clock.displayElapsedMs);
  const unitKeys = deriveUnitKeys(snapshot, activeIssue, scenarios);
  const distress = deriveDistress(snapshot.panicLevel);

  function handleSelectScenario(id: ScenarioId) {
    setChannelMessage(null);
    clearBoardError();
    sendCommand({ type: "select_scenario", scenarioId: id });
  }

  function handleAnswerSim() {
    setChannelMessage(null);
    clearBoardError();
    if (snapshot.mode !== "sim") {
      sendCommand({ type: "reset", scenarioId: snapshot.scenarioId });
      window.setTimeout(() => {
        simRef.current?.connect(snapshot.boardId, snapshot.scenarioId);
      }, 120);
      return;
    }
    simRef.current?.connect(snapshot.boardId, snapshot.scenarioId);
  }

  function handleEndCall() {
    simRef.current?.disconnect(true);
    webrtcCallRef.current?.disconnect?.();
    webrtcDeviceRef.current?.destroy();
    webrtcCallRef.current = null;
    webrtcDeviceRef.current = null;
    sendCommand({ type: "end_call" });
  }

  function handleManualBargeIn() {
    if (!caps.manualCutIn) return;
    simRef.current?.bargeIn();
  }

  function handleStartPtt() {
    if (!caps.pushToTalk) return;
    simRef.current?.startPtt();
  }

  function handleStopPtt() {
    if (!caps.pushToTalk) return;
    simRef.current?.stopPtt();
  }

  function handleToggleMute() {
    simRef.current?.setMuted(!simStatus.muted);
  }

  function handleSendUtterance(text: string) {
    if (!caps.textInput) return;
    simRef.current?.sendDispatcherUtterance(text);
  }

  function handleDispatchDigit(digit: string) {
    if (!caps.boardDtmf) return;
    if (snapshot.mode === "webrtc" && webrtcCallRef.current) {
      sendWebRtcDigit(webrtcCallRef.current, digit);
      return;
    }
    simRef.current?.sendDtmf(digit);
  }

  async function handleStartWebRtc(accessCode: string) {
    setChannelMessage(null);
    clearBoardError();
    setWebrtcBusy(true);
    try {
      const { device, call } = await startTwilioWebRtcCall({
        accessCode,
        boardId: snapshot.boardId,
        scenarioId: snapshot.scenarioId,
        onDisconnected: () => {
          webrtcCallRef.current = null;
          webrtcDeviceRef.current = null;
          if (phaseRef.current === "IDLE") {
            setChannelMessage((prev) =>
              prev ??
              "Browser call ended before connecting to caller. Check microphone permissions or retry."
            );
          }
        },
        onError: (msg) => setChannelMessage(msg)
      });
      webrtcDeviceRef.current = device;
      webrtcCallRef.current = call;
    } catch (err) {
      setChannelMessage(
        err instanceof Error ? err.message : "Browser call connection failed."
      );
    } finally {
      setWebrtcBusy(false);
    }
  }

  async function handleTriggerOutbound(accessCode: string, phone: string) {
    setChannelMessage(null);
    clearBoardError();
    try {
      const res = await triggerTwilioOutbound({
        accessCode,
        phoneNumber: phone,
        boardId: snapshot.boardId,
        scenarioId: snapshot.scenarioId
      });
      setChannelMessage(`Outbound call initiated (${res.callSid ?? "queued"}).`);
    } catch (err) {
      setChannelMessage(
        err instanceof Error ? err.message : "Outbound trigger rejected."
      );
    }
  }

  function handleResetTo(scenarioId: ScenarioId) {
    setChannelMessage(null);
    clearBoardError();
    simRef.current?.disconnect(false);
    clearLiveCallerTurn();
    sendCommand({ type: "reset", scenarioId });
  }

  function handleNextScenario() {
    const idx = SCENARIO_ORDER.indexOf(snapshot.scenarioId);
    const nextScenario =
      SCENARIO_ORDER[(idx + 1) % SCENARIO_ORDER.length] ?? "grease-fire-oak";
    handleResetTo(nextScenario);
  }

  useHotkeys({
    phase,
    caps,
    callerSpeaking,
    onAnswerIdle: () => {
      if (idleMode === "sim") {
        handleAnswerSim();
      }
    },
    onStartPtt: handleStartPtt,
    onStopPtt: handleStopPtt,
    onManualBargeIn: handleManualBargeIn,
    onDispatchDigit: handleDispatchDigit
  });

  const combinedError = channelMessage ?? boardError;

  const rightPane =
    phase === "IDLE" ? (
      <LineQueue
        config={config}
        snapshot={snapshot}
        selectedMode={idleMode}
        onSelectMode={handleSelectMode}
        onSelectScenario={handleSelectScenario}
        onAnswerSim={handleAnswerSim}
        onStartWebRtc={handleStartWebRtc}
        onTriggerOutbound={handleTriggerOutbound}
        webrtcBusy={webrtcBusy}
        errorMessage={combinedError}
      />
    ) : phase === "ACTIVE" && nextAction ? (
      <ActiveDesk
        snapshot={snapshot}
        scenarios={scenarios}
        clockLabel={clock.displayLabel}
        callerSpeaking={callerSpeaking}
        micListening={simStatus.micListening}
        muted={simStatus.muted}
        caps={caps}
        distress={distress}
        logRows={logRows}
        nextAction={nextAction}
        unitKeys={unitKeys}
        onToggleMute={handleToggleMute}
        onManualBargeIn={handleManualBargeIn}
        onStartPtt={handleStartPtt}
        onStopPtt={handleStopPtt}
        onSendUtterance={handleSendUtterance}
        onDispatchDigit={handleDispatchDigit}
        onEndCall={handleEndCall}
        channelMessage={combinedError}
      />
    ) : (
      <ReviewSheet
        snapshot={snapshot}
        logRows={logRows}
        onRetry={() => handleResetTo(snapshot.scenarioId)}
        onNextScenario={handleNextScenario}
      />
    );

  return (
    <Console
      phase={phase}
      mode={snapshot.mode}
      linkState={linkState}
      leftTop={<CadMap snapshot={snapshot} activeIssue={activeIssue} />}
      leftBottom={<IntakeStrip phase={phase} slots={intakeSlots} />}
      rightPane={rightPane}
      bottomTape={<SignalTape phase={phase} tape={tape} />}
    />
  );
}

export function App() {
  const isFixtureMode =
    import.meta.env.DEV &&
    typeof window !== "undefined" &&
    window.location.hash.startsWith("#fixtures") &&
    LazyFixtureSheet !== null;

  if (isFixtureMode && LazyFixtureSheet) {
    return (
      <Suspense fallback={<div className="h-[100dvh] bg-plane-0" />}>
        <LazyFixtureSheet />
      </Suspense>
    );
  }

  return <LiveConsole />;
}
