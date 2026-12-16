import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowClockwise, Headset, Shield } from "@phosphor-icons/react";
import type {
  BoardOutboundMessage,
  ConfigStatusResponse,
  ScenarioId,
  SessionSnapshot
} from "../shared/protocol";
import { CadMap } from "./components/CadMap";
import { DebriefPanel } from "./components/DebriefPanel";
import { TelephonyDeck, type ChannelTab } from "./components/TelephonyDeck";
import { TranscriptPane } from "./components/TranscriptPane";
import { playDtmfTone } from "./lib/audio";
import {
  LocalConversationRelaySimulator,
  type SimulatorStatus
} from "./lib/simulator-relay";

const FALLBACK_SNAPSHOT: SessionSnapshot = {
  sessionCode: "INIT",
  scenarioId: "grease-fire-oak",
  scenarioCode: "10-70 ALFA",
  scenarioTitle: "Apartment Kitchen Grease Fire",
  callerName: "Devon Kowalski",
  status: "IDLE",
  mode: "sim",
  startedAtMs: null,
  lastActivityAtMs: null,
  elapsedMs: 0,
  panicLevel: 88,
  controlTakenAtMs: null,
  interruptCount: 0,
  silencePromptsSent: 0,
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
  locationHint: "North Oak Sector",
  incidentPoint: { x: 610, y: 245 },
  completionReason: null
};

const SCENARIO_ORDER: ScenarioId[] = [
  "grease-fire-oak",
  "bridge-collision-harbor",
  "lost-child-redwood"
];

interface VoiceCallLike {
  sendDigits?: (digits: string) => void;
  disconnect?: () => void;
  on?: (event: string, cb: () => void) => void;
}

interface VoiceDeviceLike {
  connect: (options?: { params?: Record<string, string> }) => Promise<VoiceCallLike>;
  destroy: () => void;
}

export function App() {
  const [config, setConfig] = useState<ConfigStatusResponse | null>(null);
  const [snapshot, setSnapshot] = useState<SessionSnapshot>(FALLBACK_SNAPSHOT);
  const [channelTab, setChannelTab] = useState<ChannelTab>("sim");
  const [channelMessage, setChannelMessage] = useState<string | null>(null);
  const [pstnArmedSeconds, setPstnArmedSeconds] = useState(0);
  const [liveCallerTurn, setLiveCallerTurn] = useState<{
    turnId: string;
    text: string;
  } | null>(null);
  const [simStatus, setSimStatus] = useState<SimulatorStatus>({
    connected: false,
    callerSpeaking: false,
    ttsSupported: true,
    sttSupported: false,
    micListening: false
  });
  const [webrtcActive, setWebrtcActive] = useState(false);
  const [webrtcBusy, setWebrtcBusy] = useState(false);

  const boardWsRef = useRef<WebSocket | null>(null);
  const simRef = useRef<LocalConversationRelaySimulator | null>(null);
  const webrtcDeviceRef = useRef<VoiceDeviceLike | null>(null);
  const webrtcCallRef = useRef<VoiceCallLike | null>(null);

  const connectBoardSocket = useCallback((sessionCode: string) => {
    if (boardWsRef.current) {
      boardWsRef.current.close();
      boardWsRef.current = null;
    }

    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(
      `${protocol}//${window.location.host}/ws/board?sessionCode=${encodeURIComponent(
        sessionCode
      )}`
    );
    boardWsRef.current = ws;

    ws.onmessage = (event) => {
      if (typeof event.data !== "string") return;
      let msg: BoardOutboundMessage;
      try {
        msg = JSON.parse(event.data) as BoardOutboundMessage;
      } catch {
        return;
      }

      if (msg.type === "snapshot") {
        setSnapshot(msg.snapshot);
        simRef.current?.setPanicLevel(msg.snapshot.panicLevel);
        if (msg.snapshot.status !== "ACTIVE") {
          setLiveCallerTurn(null);
        }
      } else if (msg.type === "caller_speech") {
        simRef.current?.setPanicLevel(msg.panicLevel);
        setLiveCallerTurn(
          msg.done ? null : { turnId: msg.turnId, text: msg.text }
        );
      } else if (msg.type === "error") {
        setChannelMessage(msg.message);
      }
    };
  }, []);

  useEffect(() => {
    simRef.current = new LocalConversationRelaySimulator(
      (nextStatus) => setSimStatus(nextStatus),
      () => setLiveCallerTurn(null)
    );

    let cancelled = false;
    async function bootstrap() {
      try {
        const [cfgRes, sessionRes] = await Promise.all([
          fetch("/api/config/status"),
          fetch("/api/session", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ scenarioId: "grease-fire-oak", mode: "sim" })
          })
        ]);
        if (cancelled) return;
        if (cfgRes.ok) {
          setConfig((await cfgRes.json()) as ConfigStatusResponse);
        }
        if (sessionRes.ok) {
          const data = (await sessionRes.json()) as {
            snapshot: SessionSnapshot;
          };
          setSnapshot(data.snapshot);
          connectBoardSocket(data.snapshot.sessionCode);
        }
      } catch {
        setChannelMessage("Unable to reach dispatch worker backend.");
      }
    }

    void bootstrap();

    return () => {
      cancelled = true;
      simRef.current?.disconnect(false);
      boardWsRef.current?.close();
      webrtcDeviceRef.current?.destroy();
    };
  }, [connectBoardSocket]);

  useEffect(() => {
    if (pstnArmedSeconds <= 0) return;
    const timer = setInterval(() => {
      setPstnArmedSeconds((s) => (s > 1 ? s - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [pstnArmedSeconds]);

  function sendBoardCommand(payload: object) {
    const ws = boardWsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  function handleSelectScenario(id: ScenarioId) {
    setChannelMessage(null);
    sendBoardCommand({ type: "select_scenario", scenarioId: id });
  }

  function handleReset(nextScenario?: ScenarioId) {
    setChannelMessage(null);
    simRef.current?.disconnect(false);
    setLiveCallerTurn(null);
    sendBoardCommand({
      type: "reset",
      scenarioId: nextScenario ?? snapshot.scenarioId
    });
  }

  function handleStartSim() {
    setChannelMessage(null);
    simRef.current?.connect(snapshot.sessionCode, snapshot.scenarioId);
  }

  function handleEndCall() {
    simRef.current?.disconnect(true);
    sendBoardCommand({ type: "end_call" });
  }

  function handleBargeIn() {
    simRef.current?.bargeIn();
  }

  function handleToggleMic() {
    simRef.current?.toggleMic();
  }

  function handleSendUtterance(text: string) {
    simRef.current?.sendDispatcherUtterance(text);
  }

  function handleSendDtmf(digit: string) {
    if (webrtcActive && webrtcCallRef.current?.sendDigits) {
      playDtmfTone(digit);
      webrtcCallRef.current.sendDigits(digit);
      return;
    }
    simRef.current?.sendDtmf(digit);
  }

  async function handleArmPstn() {
    setChannelMessage(null);
    const res = await fetch(
      `/api/session/${encodeURIComponent(snapshot.sessionCode)}/arm-pstn`,
      { method: "POST" }
    );
    if (!res.ok) {
      setChannelMessage("Failed to arm PSTN board sync.");
      return;
    }
    const data = (await res.json()) as { ttlSeconds: number };
    setPstnArmedSeconds(data.ttlSeconds);
    setChannelMessage(
      `Board ${snapshot.sessionCode} armed for next inbound PSTN call.`
    );
  }

  async function handleStartWebRtc(accessCode: string) {
    setChannelMessage(null);
    setWebrtcBusy(true);
    try {
      const res = await fetch("/api/twilio/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accessCode,
          sessionCode: snapshot.sessionCode
        })
      });
      const data = (await res.json()) as { token?: string; error?: string };
      if (!res.ok || !data.token) {
        setChannelMessage(data.error || "Unable to mint WebRTC Voice token.");
        return;
      }

      const sdk = await import("@twilio/voice-sdk");
      const device = new sdk.Device(data.token, {
        logLevel: 1
      }) as unknown as VoiceDeviceLike;
      webrtcDeviceRef.current = device;

      const call = await device.connect({
        params: {
          sessionCode: snapshot.sessionCode,
          scenarioId: snapshot.scenarioId,
          mode: "webrtc"
        }
      });
      webrtcCallRef.current = call;
      setWebrtcActive(true);
      call.on?.("disconnect", () => {
        setWebrtcActive(false);
        webrtcCallRef.current = null;
      });
    } catch {
      setChannelMessage("WebRTC softphone connection failed.");
    } finally {
      setWebrtcBusy(false);
    }
  }

  function handleStopWebRtc() {
    webrtcCallRef.current?.disconnect?.();
    webrtcDeviceRef.current?.destroy();
    webrtcCallRef.current = null;
    webrtcDeviceRef.current = null;
    setWebrtcActive(false);
  }

  async function handleTriggerOutbound(accessCode: string, phone: string) {
    setChannelMessage(null);
    const res = await fetch("/api/twilio/outbound", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        accessCode,
        phoneNumber: phone,
        sessionCode: snapshot.sessionCode,
        scenarioId: snapshot.scenarioId
      })
    });
    const data = (await res.json()) as { callSid?: string; error?: string };
    if (!res.ok) {
      setChannelMessage(data.error || "Outbound trigger rejected.");
      return;
    }
    setChannelMessage(`Outbound call initiated (${data.callSid ?? "queued"}).`);
  }

  function handleReplayNext() {
    const idx = SCENARIO_ORDER.indexOf(snapshot.scenarioId);
    const nextScenario =
      SCENARIO_ORDER[(idx + 1) % SCENARIO_ORDER.length] ?? "grease-fire-oak";
    handleReset(nextScenario);
  }

  return (
    <div className="min-h-[100dvh] bg-[#0b0f14] text-slate-100">
      <header className="border-b border-[#1f2b38] bg-[#10161e]">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-3 px-4 py-2.5">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded border border-amber-500/50 bg-amber-500/15 text-amber-400">
              <Headset className="h-4 w-4" weight="bold" />
            </div>
            <div>
              <h1 className="text-sm font-bold tracking-tight text-slate-100">
                Hold the Line
              </h1>
              <p className="font-mono text-[10px] tracking-wider text-slate-400 uppercase">
                Twilio ConversationRelay · Reverse 911 Call-Control Simulator
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
            <span className="inline-flex items-center gap-1.5 rounded border border-[#243242] bg-[#0b0f14] px-2.5 py-1 text-slate-200">
              <Shield className="h-3.5 w-3.5 text-amber-400" weight="bold" />
              SESSION {snapshot.sessionCode}
            </span>
            <span className="rounded border border-[#243242] bg-[#0b0f14] px-2.5 py-1 text-slate-300">
              LLM:{" "}
              {config?.llmProvider === "groq"
                ? "GROQ"
                : config?.llmProvider === "gemini"
                  ? "GEMINI"
                  : "LOCAL SCRIPT"}
            </span>
            <button
              type="button"
              onClick={() => handleReset()}
              className="inline-flex items-center gap-1.5 rounded border border-[#2a3949] bg-[#141d27] px-2.5 py-1 text-slate-200 transition hover:border-amber-500/60 hover:text-amber-200 active:scale-[0.98]"
            >
              <ArrowClockwise className="h-3.5 w-3.5" weight="bold" />
              <span>Reset</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto flex max-w-[1400px] flex-col gap-4 px-4 py-4">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <CadMap
              snapshot={snapshot}
              callerSpeaking={
                simStatus.callerSpeaking || liveCallerTurn !== null
              }
            />
          </div>

          <div className="flex flex-col gap-4 lg:col-span-5">
            <TelephonyDeck
              config={config}
              snapshot={snapshot}
              simStatus={simStatus}
              channelTab={channelTab}
              onChannelTabChange={setChannelTab}
              onSelectScenario={handleSelectScenario}
              onStartSim={handleStartSim}
              onEndCall={handleEndCall}
              onBargeIn={handleBargeIn}
              onToggleMic={handleToggleMic}
              onSendUtterance={handleSendUtterance}
              onSendDtmf={handleSendDtmf}
              onArmPstn={handleArmPstn}
              pstnArmedSeconds={pstnArmedSeconds}
              webrtcActive={webrtcActive}
              webrtcBusy={webrtcBusy}
              onStartWebRtc={handleStartWebRtc}
              onStopWebRtc={handleStopWebRtc}
              onTriggerOutbound={handleTriggerOutbound}
              channelMessage={channelMessage}
            />

            <TranscriptPane
              entries={snapshot.transcript}
              liveCallerTurn={liveCallerTurn}
            />
          </div>
        </div>

        {snapshot.debrief && (
          <DebriefPanel
            debrief={snapshot.debrief}
            onReplayNext={handleReplayNext}
          />
        )}
      </main>
    </div>
  );
}
