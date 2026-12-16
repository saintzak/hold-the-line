import { useState, type FormEvent } from "react";
import {
  Broadcast,
  Globe,
  HandPalm,
  Microphone,
  MicrophoneSlash,
  PaperPlaneRight,
  Phone,
  PhoneCall,
  PhoneDisconnect,
  ShieldCheck,
  SpeakerHigh
} from "@phosphor-icons/react";
import type {
  ConfigStatusResponse,
  ScenarioId,
  ScenarioSummary,
  SessionSnapshot
} from "../../shared/protocol";
import type { SimulatorStatus } from "../lib/simulator-relay";

export type ChannelTab = "sim" | "pstn" | "webrtc";

interface TelephonyDeckProps {
  config: ConfigStatusResponse | null;
  snapshot: SessionSnapshot;
  simStatus: SimulatorStatus;
  channelTab: ChannelTab;
  onChannelTabChange: (tab: ChannelTab) => void;
  onSelectScenario: (id: ScenarioId) => void;
  onStartSim: () => void;
  onEndCall: () => void;
  onBargeIn: () => void;
  onToggleMic: () => void;
  onSendUtterance: (text: string) => void;
  onSendDtmf: (digit: string) => void;
  onArmPstn: () => Promise<void>;
  pstnArmedSeconds: number;
  webrtcActive: boolean;
  webrtcBusy: boolean;
  onStartWebRtc: (accessCode: string) => Promise<void>;
  onStopWebRtc: () => void;
  onTriggerOutbound: (accessCode: string, phone: string) => Promise<void>;
  channelMessage: string | null;
}

const KEYPAD_ROWS: Array<Array<{ digit: string; sub: string }>> = [
  [
    { digit: "1", sub: "FIRE E-14" },
    { digit: "2", sub: "EMS M-07" },
    { digit: "3", sub: "PATROL P-22" }
  ],
  [
    { digit: "4", sub: "GHI" },
    { digit: "5", sub: "JKL" },
    { digit: "6", sub: "MNO" }
  ],
  [
    { digit: "7", sub: "PQRS" },
    { digit: "8", sub: "TUV" },
    { digit: "9", sub: "ALL UNITS" }
  ],
  [
    { digit: "*", sub: "RE-LINK" },
    { digit: "0", sub: "OPER" },
    { digit: "#", sub: "HOLD" }
  ]
];

export function TelephonyDeck({
  config,
  snapshot,
  simStatus,
  channelTab,
  onChannelTabChange,
  onSelectScenario,
  onStartSim,
  onEndCall,
  onBargeIn,
  onToggleMic,
  onSendUtterance,
  onSendDtmf,
  onArmPstn,
  pstnArmedSeconds,
  webrtcActive,
  webrtcBusy,
  onStartWebRtc,
  onStopWebRtc,
  onTriggerOutbound,
  channelMessage
}: TelephonyDeckProps) {
  const [draftText, setDraftText] = useState("");
  const [accessCode, setAccessCode] = useState("DISPATCH-2027");
  const [outboundPhone, setOutboundPhone] = useState("");
  const [arming, setArming] = useState(false);
  const [callingOutbound, setCallingOutbound] = useState(false);

  const scenarios: ScenarioSummary[] = config?.scenarios ?? [];
  const activeScenario =
    scenarios.find((s) => s.id === snapshot.scenarioId) ?? scenarios[0];
  const isCallActive = snapshot.status === "ACTIVE";
  const panicBarColor =
    snapshot.panicLevel >= 70
      ? "bg-red-500"
      : snapshot.panicLevel >= 40
        ? "bg-amber-500"
        : "bg-emerald-500";

  function handleSubmitText(e: FormEvent) {
    e.preventDefault();
    const cleaned = draftText.trim();
    if (!cleaned) return;
    onSendUtterance(cleaned);
    setDraftText("");
  }

  async function handleArmPstnClick() {
    setArming(true);
    try {
      await onArmPstn();
    } finally {
      setArming(false);
    }
  }

  async function handleOutboundSubmit(e: FormEvent) {
    e.preventDefault();
    setCallingOutbound(true);
    try {
      await onTriggerOutbound(accessCode, outboundPhone);
    } finally {
      setCallingOutbound(false);
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-[#1f2b38] bg-[#111820] p-4">
      {/* Scenario Selector */}
      <div>
        <div className="mb-2 flex items-center justify-between">
          <span className="font-mono text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
            Incident Queue (3 Shifts)
          </span>
          <span className="font-mono text-[11px] text-slate-400">
            Caller: {snapshot.callerName}
          </span>
        </div>
        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
          {scenarios.map((sc) => {
            const selected = sc.id === snapshot.scenarioId;
            return (
              <button
                key={sc.id}
                type="button"
                disabled={isCallActive}
                onClick={() => onSelectScenario(sc.id)}
                className={`rounded border px-2.5 py-2 text-left transition active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60 ${
                  selected
                    ? "border-amber-500 bg-amber-500/12 text-amber-100"
                    : "border-[#233140] bg-[#0d131a] text-slate-300 hover:border-slate-500"
                }`}
              >
                <div className="font-mono text-[10px] font-bold text-amber-400">
                  {sc.code}
                </div>
                <div className="mt-0.5 truncate text-xs font-medium">
                  {sc.title}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Panic Meter */}
      <div className="rounded border border-[#1f2b38] bg-[#0b0f14] px-3 py-2">
        <div className="mb-1.5 flex items-center justify-between font-mono text-[11px]">
          <span className="text-slate-400 uppercase">Caller Panic Level</span>
          <span className="font-bold text-slate-100">
            {snapshot.panicLevel}/100
          </span>
        </div>
        <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
          <div
            className={`h-full transition-all duration-300 ${panicBarColor}`}
            style={{ width: `${snapshot.panicLevel}%` }}
          />
        </div>
      </div>

      {/* Entry Channel Tabs */}
      <div className="grid grid-cols-3 gap-1 rounded-md border border-[#1f2b38] bg-[#0b0f14] p-1">
        <button
          type="button"
          onClick={() => onChannelTabChange("sim")}
          className={`flex items-center justify-center gap-1.5 rounded px-2 py-1.5 text-xs font-medium transition ${
            channelTab === "sim"
              ? "bg-amber-500 text-slate-950 font-semibold"
              : "text-slate-300 hover:text-white"
          }`}
        >
          <SpeakerHigh className="h-3.5 w-3.5 shrink-0" weight="bold" />
          <span>$0 Simulator</span>
        </button>
        <button
          type="button"
          onClick={() => onChannelTabChange("pstn")}
          className={`flex items-center justify-center gap-1.5 rounded px-2 py-1.5 text-xs font-medium transition ${
            channelTab === "pstn"
              ? "bg-amber-500 text-slate-950 font-semibold"
              : "text-slate-300 hover:text-white"
          }`}
        >
          <Phone className="h-3.5 w-3.5 shrink-0" weight="bold" />
          <span>Live PSTN</span>
        </button>
        <button
          type="button"
          onClick={() => onChannelTabChange("webrtc")}
          className={`flex items-center justify-center gap-1.5 rounded px-2 py-1.5 text-xs font-medium transition ${
            channelTab === "webrtc"
              ? "bg-amber-500 text-slate-950 font-semibold"
              : "text-slate-300 hover:text-white"
          }`}
        >
          <Globe className="h-3.5 w-3.5 shrink-0" weight="bold" />
          <span>WebRTC / US</span>
        </button>
      </div>

      {/* Tab Content */}
      {channelTab === "sim" && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            {!isCallActive ? (
              <button
                type="button"
                onClick={onStartSim}
                className="flex flex-1 items-center justify-center gap-2 rounded-md bg-amber-500 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-amber-400 active:scale-[0.98]"
              >
                <PhoneCall className="h-4 w-4 shrink-0" weight="bold" />
                <span>Answer 911 Line</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onBargeIn}
                  disabled={!simStatus.callerSpeaking}
                  className="flex flex-1 items-center justify-center gap-2 rounded-md border border-amber-400 bg-amber-500/20 px-3 py-2.5 text-xs font-bold text-amber-200 transition hover:bg-amber-500/30 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <HandPalm className="h-4 w-4 shrink-0" weight="bold" />
                  <span>Cut In (Barge-In)</span>
                </button>
                {simStatus.sttSupported && (
                  <button
                    type="button"
                    onClick={onToggleMic}
                    className={`flex items-center justify-center gap-1.5 rounded-md border px-3 py-2.5 text-xs font-semibold transition active:scale-[0.98] ${
                      simStatus.micListening
                        ? "border-red-400 bg-red-500/25 text-red-100"
                        : "border-[#2a3949] bg-[#0d131a] text-slate-200 hover:border-slate-400"
                    }`}
                  >
                    {simStatus.micListening ? (
                      <Microphone className="h-4 w-4 shrink-0" weight="fill" />
                    ) : (
                      <MicrophoneSlash
                        className="h-4 w-4 shrink-0"
                        weight="bold"
                      />
                    )}
                    <span>{simStatus.micListening ? "Mic Live" : "Voice Mic"}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onEndCall}
                  className="flex items-center justify-center gap-1.5 rounded-md border border-red-500/60 bg-red-950/50 px-3 py-2.5 text-xs font-semibold text-red-200 transition hover:bg-red-900/60 active:scale-[0.98]"
                >
                  <PhoneDisconnect className="h-4 w-4 shrink-0" weight="bold" />
                  <span>Hang Up</span>
                </button>
              </>
            )}
          </div>

          {/* Quick Tactical Utterance Chips */}
          {activeScenario && (
            <div>
              <div className="mb-1.5 font-mono text-[10px] tracking-wider text-slate-400 uppercase">
                Tactical Dispatch Prompts (Auto-Triggers Barge-In)
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {activeScenario.quickUtterances.map((chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    disabled={!isCallActive}
                    onClick={() => onSendUtterance(chip.utterance)}
                    className="rounded border border-[#243242] bg-[#0d131a] px-2.5 py-2 text-left text-xs text-slate-200 transition hover:border-amber-500/70 hover:text-amber-100 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <div className="font-semibold text-amber-300">
                      {chip.label}
                    </div>
                    <div className="mt-0.5 line-clamp-1 text-[11px] text-slate-400">
                      {chip.utterance}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Free-text Dispatcher Input */}
          <form onSubmit={handleSubmitText} className="flex gap-2">
            <label htmlFor="dispatcher-input" className="sr-only">
              Dispatcher spoken prompt
            </label>
            <input
              id="dispatcher-input"
              type="text"
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
              disabled={!isCallActive}
              placeholder={
                isCallActive
                  ? "Speak or type command to interrupt caller..."
                  : "Answer line above to start dispatch call"
              }
              className="flex-1 rounded-md border border-[#263546] bg-[#0b0f14] px-3 py-2 text-xs text-slate-100 placeholder:text-slate-400 focus:border-amber-500 focus:outline-none disabled:opacity-50"
            />
            <button
              type="submit"
              disabled={!isCallActive || !draftText.trim()}
              className="flex items-center gap-1.5 rounded-md bg-amber-500 px-3 py-2 text-xs font-bold text-slate-950 transition hover:bg-amber-400 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <PaperPlaneRight className="h-3.5 w-3.5" weight="bold" />
              <span>Send</span>
            </button>
          </form>
        </div>
      )}

      {channelTab === "pstn" && (
        <div className="flex flex-col gap-2.5 rounded-md border border-[#233140] bg-[#0b0f14] p-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-mono text-[11px] font-semibold text-slate-300 uppercase">
              Twilio PSTN Dial-In Sync
            </span>
            <span
              className={`rounded px-2 py-0.5 font-mono text-[10px] font-bold ${
                config?.pstnConfigured
                  ? "bg-emerald-950 text-emerald-300 border border-emerald-500/40"
                  : "bg-slate-800 text-slate-300 border border-slate-700"
              }`}
            >
              {config?.pstnConfigured ? "PSTN READY" : "LOCAL SIM MODE"}
            </span>
          </div>
          <p className="text-slate-300 leading-relaxed">
            {config?.phoneNumberDisplay
              ? `Dial ${config.phoneNumberDisplay} from any phone. Arm this screen first so your inbound call links directly to CAD session ${snapshot.sessionCode} with zero PIN prompt.`
              : "Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_PHONE_NUMBER in .dev.vars or Wrangler secrets to accept live phone calls."}
          </p>
          <button
            type="button"
            disabled={arming}
            onClick={handleArmPstnClick}
            className="flex items-center justify-center gap-2 rounded-md border border-amber-500/60 bg-amber-500/15 px-3 py-2 font-semibold text-amber-200 transition hover:bg-amber-500/25 active:scale-[0.98] disabled:opacity-50"
          >
            <Broadcast className="h-4 w-4 shrink-0" weight="bold" />
            <span>
              {pstnArmedSeconds > 0
                ? `PSTN Sync Armed (${pstnArmedSeconds}s)`
                : "Arm Zero-PIN PSTN Sync"}
            </span>
          </button>
        </div>
      )}

      {channelTab === "webrtc" && (
        <div className="flex flex-col gap-3 rounded-md border border-[#233140] bg-[#0b0f14] p-3 text-xs">
          <div>
            <label
              htmlFor="judge-code-input"
              className="mb-1 block font-mono text-[10px] font-semibold tracking-wider text-slate-400 uppercase"
            >
              Judge Access Code
            </label>
            <input
              id="judge-code-input"
              type="text"
              value={accessCode}
              onChange={(e) => setAccessCode(e.target.value)}
              className="w-full rounded border border-[#263546] bg-[#111820] px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-amber-500 focus:outline-none"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            {!webrtcActive ? (
              <button
                type="button"
                disabled={!config?.webrtcConfigured || webrtcBusy}
                onClick={() => onStartWebRtc(accessCode)}
                className="flex items-center justify-center gap-2 rounded-md bg-amber-500 px-3 py-2 font-bold text-slate-950 transition hover:bg-amber-400 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <ShieldCheck className="h-4 w-4 shrink-0" weight="bold" />
                <span>
                  {config?.webrtcConfigured
                    ? webrtcBusy
                      ? "Connecting Softphone..."
                      : "Start Browser Softphone (WebRTC)"
                    : "WebRTC Keys Not Configured"}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={onStopWebRtc}
                className="flex items-center justify-center gap-2 rounded-md border border-red-500/60 bg-red-950/60 px-3 py-2 font-semibold text-red-100"
              >
                <PhoneDisconnect className="h-4 w-4 shrink-0" weight="bold" />
                <span>Disconnect WebRTC Call</span>
              </button>
            )}
          </div>

          <form
            onSubmit={handleOutboundSubmit}
            className="flex flex-col gap-1.5 border-t border-[#1f2b38] pt-2.5"
          >
            <label
              htmlFor="outbound-phone-input"
              className="font-mono text-[10px] font-semibold tracking-wider text-slate-400 uppercase"
            >
              US / Canada Outbound Callback (+1)
            </label>
            <div className="flex gap-2">
              <input
                id="outbound-phone-input"
                type="tel"
                value={outboundPhone}
                onChange={(e) => setOutboundPhone(e.target.value)}
                placeholder="+14155550199"
                className="flex-1 rounded border border-[#263546] bg-[#111820] px-2.5 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={
                  !config?.outboundConfigured ||
                  callingOutbound ||
                  !outboundPhone.trim()
                }
                className="rounded border border-amber-500/60 bg-amber-500/15 px-3 py-1.5 font-semibold text-amber-200 transition hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {callingOutbound ? "Dialing..." : "Call Me"}
              </button>
            </div>
          </form>
        </div>
      )}

      {channelMessage && (
        <div className="rounded border border-amber-500/40 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
          {channelMessage}
        </div>
      )}

      {/* Dual-Channel DTMF Dispatch Keypad */}
      <div>
        <div className="mb-1.5 flex items-center justify-between font-mono text-[10px] tracking-wider text-slate-400 uppercase">
          <span>DTMF Dispatch Keypad (Silent Unit Routing)</span>
          <span>1:Fire · 2:EMS · 3:Patrol · 9:All</span>
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {KEYPAD_ROWS.flat().map((key) => {
            const isDispatchKey =
              key.digit === "1" ||
              key.digit === "2" ||
              key.digit === "3" ||
              key.digit === "9";
            return (
              <button
                key={key.digit}
                type="button"
                onClick={() => onSendDtmf(key.digit)}
                className={`flex flex-col items-center justify-center rounded border py-2 transition active:scale-[0.97] ${
                  isDispatchKey
                    ? "border-amber-500/45 bg-[#151e29] text-slate-100 hover:border-amber-400 hover:bg-amber-500/15"
                    : "border-[#1f2b38] bg-[#0c1218] text-slate-300 hover:border-slate-600"
                }`}
              >
                <span className="font-mono text-sm font-bold leading-none">
                  {key.digit}
                </span>
                <span
                  className={`mt-1 font-mono text-[9px] font-semibold tracking-wide ${
                    key.digit === "1"
                      ? "text-red-300"
                      : key.digit === "2"
                        ? "text-emerald-300"
                        : key.digit === "3"
                          ? "text-sky-300"
                          : isDispatchKey
                            ? "text-amber-300"
                            : "text-slate-500"
                  }`}
                >
                  {key.sub}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
