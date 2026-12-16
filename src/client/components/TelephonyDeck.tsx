import { useRef, useState, type FormEvent } from "react";
import {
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
  webrtcActive,
  webrtcBusy,
  onStartWebRtc,
  onStopWebRtc,
  onTriggerOutbound,
  channelMessage
}: TelephonyDeckProps) {
  const [draftText, setDraftText] = useState("");
  const [accessCode, setAccessCode] = useState("");
  const [outboundPhone, setOutboundPhone] = useState("");
  const [callingOutbound, setCallingOutbound] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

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
          <span className="font-mono text-[11px] font-semibold tracking-wider text-slate-300 uppercase">
            Incident Queue (3 Shifts)
          </span>
          <span className="font-mono text-[11px] text-slate-300">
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
                <div className="font-mono text-[11px] font-bold text-amber-400">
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
          <span className="text-slate-300 uppercase">Caller Panic Level</span>
          <span className="font-bold text-slate-100">
            {snapshot.panicLevel}/100
          </span>
        </div>
        <div
          role="meter"
          aria-label="Caller panic level"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={snapshot.panicLevel}
          className="h-2 w-full overflow-hidden rounded-full bg-slate-800"
        >
          <div
            className={`h-full transition-all duration-300 ${panicBarColor}`}
            style={{ width: `${snapshot.panicLevel}%` }}
          />
        </div>
      </div>

      {/* Entry Channel Tabs */}
      <div
        role="tablist"
        aria-label="Connection mode"
        className="grid grid-cols-3 gap-1 rounded-md border border-[#1f2b38] bg-[#0b0f14] p-1"
      >
        <button
          role="tab"
          aria-selected={channelTab === "sim"}
          type="button"
          onClick={() => onChannelTabChange("sim")}
          className={`flex items-center justify-center gap-1.5 rounded px-2 py-1.5 text-xs font-medium transition ${
            channelTab === "sim"
              ? "bg-amber-500 font-semibold text-slate-950"
              : "text-slate-300 hover:text-white"
          }`}
        >
          <SpeakerHigh className="h-3.5 w-3.5 shrink-0" weight="bold" />
          <span>Practice in browser</span>
        </button>
        <button
          role="tab"
          aria-selected={channelTab === "pstn"}
          type="button"
          onClick={() => onChannelTabChange("pstn")}
          className={`flex items-center justify-center gap-1.5 rounded px-2 py-1.5 text-xs font-medium transition ${
            channelTab === "pstn"
              ? "bg-amber-500 font-semibold text-slate-950"
              : "text-slate-300 hover:text-white"
          }`}
        >
          <Phone className="h-3.5 w-3.5 shrink-0" weight="bold" />
          <span>Call from phone</span>
        </button>
        <button
          role="tab"
          aria-selected={channelTab === "webrtc"}
          type="button"
          onClick={() => onChannelTabChange("webrtc")}
          className={`flex items-center justify-center gap-1.5 rounded px-2 py-1.5 text-xs font-medium transition ${
            channelTab === "webrtc"
              ? "bg-amber-500 font-semibold text-slate-950"
              : "text-slate-300 hover:text-white"
          }`}
        >
          <Globe className="h-3.5 w-3.5 shrink-0" weight="bold" />
          <span>Call from browser</span>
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
                  onClick={() => {
                    onBargeIn();
                    inputRef.current?.focus();
                  }}
                  disabled={!simStatus.callerSpeaking}
                  title="Silence the caller mid-sentence so you can type or speak a command"
                  className="flex flex-1 items-center justify-center gap-2 rounded-md border border-[#2a3949] bg-[#0d131a] px-3 py-2.5 text-xs font-semibold text-slate-200 transition hover:border-amber-500/60 hover:text-amber-100 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <HandPalm className="h-4 w-4 shrink-0" weight="bold" />
                  <span>Silence Caller (Barge-In)</span>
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

          <p className="text-[11px] text-slate-300">
            {simStatus.sttSupported
              ? "Voice Mic uses your browser's speech recognizer (Chrome/Edge); typed prompts and quick buttons work in every browser."
              : "Voice Mic is unavailable in this browser; use tactical buttons or typed prompts below."}
          </p>

          {/* Quick Tactical Utterance Chips */}
          {activeScenario && (
            <div>
              <div className="mb-1.5 font-mono text-[11px] tracking-wider text-slate-300 uppercase">
                1-Click Tactical Commands (Barges In &amp; Speaks)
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
                    <div className="mt-0.5 line-clamp-1 text-[11px] text-slate-300">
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
              ref={inputRef}
              id="dispatcher-input"
              type="text"
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
              disabled={!isCallActive}
              placeholder={
                isCallActive
                  ? "Type command (e.g. Where are you?) and press Send..."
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
        <div className="flex flex-col gap-3 rounded-md border border-[#233140] bg-[#0b0f14] p-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-mono text-[11px] font-semibold text-slate-200 uppercase">
              Twilio Phone Dial-In
            </span>
            <span
              className={`rounded px-2 py-0.5 font-mono text-[11px] font-bold ${
                config?.pstnConfigured
                  ? "border border-emerald-500/40 bg-emerald-950 text-emerald-300"
                  : "border border-slate-700 bg-slate-800 text-slate-300"
              }`}
            >
              {config?.pstnConfigured ? "PHONE READY" : "NOT CONFIGURED"}
            </span>
          </div>
          <p className="leading-relaxed text-slate-300">
            {config?.phoneNumberDisplay
              ? `Dial ${config.phoneNumberDisplay} from any phone and enter your 6-digit board code when prompted to watch this live map update.`
              : "Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_PHONE_NUMBER in .dev.vars or Wrangler secrets to accept live phone calls."}
          </p>
          <div className="rounded border border-amber-500/40 bg-amber-950/20 px-3 py-2.5 text-center">
            <div className="font-mono text-[11px] tracking-wider text-amber-300 uppercase">
              6-Digit Board Link Code
            </div>
            <div className="mt-1 font-mono text-2xl font-bold tracking-[0.25em] text-amber-200">
              {snapshot.linkCode}
            </div>
          </div>
        </div>
      )}

      {channelTab === "webrtc" && (
        <div className="flex flex-col gap-3 rounded-md border border-[#233140] bg-[#0b0f14] p-3 text-xs">
          <div>
            <label
              htmlFor="judge-code-input"
              className="mb-1 block font-mono text-[11px] font-semibold tracking-wider text-slate-300 uppercase"
            >
              Judge Access Code
            </label>
            <input
              id="judge-code-input"
              type="password"
              value={accessCode}
              onChange={(e) => setAccessCode(e.target.value)}
              placeholder="Enter judge access code"
              className="w-full rounded border border-[#263546] bg-[#111820] px-2.5 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-400 focus:border-amber-500 focus:outline-none"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            {!webrtcActive ? (
              <button
                type="button"
                disabled={
                  !config?.webrtcConfigured || webrtcBusy || !accessCode.trim()
                }
                onClick={() => onStartWebRtc(accessCode)}
                className="flex items-center justify-center gap-2 rounded-md bg-amber-500 px-3 py-2 font-bold text-slate-950 transition hover:bg-amber-400 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <ShieldCheck className="h-4 w-4 shrink-0" weight="bold" />
                <span>
                  {config?.webrtcConfigured
                    ? webrtcBusy
                      ? "Connecting Browser Call..."
                      : "Start Browser Call (WebRTC)"
                    : "Browser Calling Not Configured"}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={onStopWebRtc}
                className="flex items-center justify-center gap-2 rounded-md border border-red-500/60 bg-red-950/60 px-3 py-2 font-semibold text-red-100"
              >
                <PhoneDisconnect className="h-4 w-4 shrink-0" weight="bold" />
                <span>Disconnect Browser Call</span>
              </button>
            )}
          </div>

          {config?.outboundEnabled && (
            <form
              onSubmit={handleOutboundSubmit}
              className="flex flex-col gap-1.5 border-t border-[#1f2b38] pt-2.5"
            >
              <label
                htmlFor="outbound-phone-input"
                className="font-mono text-[11px] font-semibold tracking-wider text-slate-300 uppercase"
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
                  className="flex-1 rounded border border-[#263546] bg-[#111820] px-2.5 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-400 focus:border-amber-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={
                    callingOutbound ||
                    !outboundPhone.trim() ||
                    !accessCode.trim()
                  }
                  className="rounded border border-amber-500/60 bg-amber-500/15 px-3 py-1.5 font-semibold text-amber-200 transition hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {callingOutbound ? "Dialing..." : "Call Me"}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {channelMessage && (
        <div className="rounded border border-amber-500/40 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
          {channelMessage}
        </div>
      )}

      {/* Dual-Channel DTMF Dispatch Keypad */}
      {channelTab === "pstn" ? (
        <div className="rounded-md border border-[#1f2b38] bg-[#0c1218] p-3 text-xs text-slate-300">
          <div className="font-mono text-[11px] font-semibold text-amber-300 uppercase">
            Use Your Phone Keypad
          </div>
          <p className="mt-1 leading-relaxed">
            While on your phone call, press <strong className="text-slate-100">1</strong> for
            Fire E-14, <strong className="text-slate-100">2</strong> for EMS M-07,{" "}
            <strong className="text-slate-100">3</strong> for Patrol P-22, or{" "}
            <strong className="text-slate-100">9</strong> for all units.
          </p>
        </div>
      ) : (
        <div>
          <div className="mb-1.5 flex items-center justify-between font-mono text-[11px] tracking-wider text-slate-300 uppercase">
            <span>DTMF Dispatch Keypad</span>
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
                    className={`mt-1 font-mono text-[11px] font-semibold tracking-wide ${
                      key.digit === "1"
                        ? "text-red-300"
                        : key.digit === "2"
                          ? "text-emerald-300"
                          : key.digit === "3"
                            ? "text-sky-300"
                            : isDispatchKey
                              ? "text-amber-300"
                              : "text-slate-400"
                    }`}
                  >
                    {key.sub}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
