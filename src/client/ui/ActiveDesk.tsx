import { useRef, useState, type FormEvent } from "react";
import { Microphone, SpeakerHigh, SpeakerSlash } from "@phosphor-icons/react";
import type { ScenarioSummary, SessionSnapshot } from "../../shared/protocol";
import { useHoldAction } from "../hooks/useHoldAction";
import type {
  ChannelCaps,
  DistressView,
  LogRowView,
  NextActionView,
  UnitKeyView
} from "../state/derive";
import { ProtocolPrompt } from "./ProtocolPrompt";
import { UnitKeys } from "./UnitKeys";
import { VoiceLog } from "./VoiceLog";

interface ActiveDeskProps {
  snapshot: SessionSnapshot;
  scenarios: ScenarioSummary[];
  clockLabel: string;
  callerSpeaking: boolean;
  micListening: boolean;
  muted: boolean;
  caps: ChannelCaps;
  distress: DistressView;
  logRows: LogRowView[];
  nextAction: NextActionView;
  unitKeys: UnitKeyView[];
  onToggleMute: () => void;
  onManualBargeIn: () => void;
  onStartPtt: () => void;
  onStopPtt: () => void;
  onSendUtterance: (utterance: string) => void;
  onDispatchDigit: (digit: string) => void;
  onEndCall: () => void;
  channelMessage: string | null;
}

export function ActiveDesk({
  snapshot,
  scenarios,
  clockLabel,
  callerSpeaking,
  micListening,
  muted,
  caps,
  distress,
  logRows,
  nextAction,
  unitKeys,
  onToggleMute,
  onManualBargeIn,
  onStartPtt,
  onStopPtt,
  onSendUtterance,
  onDispatchDigit,
  onEndCall,
  channelMessage
}: ActiveDeskProps) {
  const [draftText, setDraftText] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const holdEnd = useHoldAction(snapshot.status === "ACTIVE", 600, onEndCall);

  const lineIndex = Math.max(
    1,
    scenarios.findIndex((s) => s.id === snapshot.scenarioId) + 1
  );

  function handleDirectiveSubmit(e: FormEvent) {
    e.preventDefault();
    const cleaned = draftText.trim();
    if (!cleaned || !caps.textInput) return;
    onSendUtterance(cleaned);
    setDraftText("");
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-plane-1">
      {/* Line Header with fixed-width timer slot */}
      <div
        data-hairline
        className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline px-5 py-3"
      >
        <div className="min-w-0">
          <div className="truncate text-[18px] leading-6 font-semibold tracking-tight text-ink-1">
            LINE {lineIndex} · {snapshot.scenarioCode}
          </div>
          <div className="mt-0.5 flex items-center gap-2 text-xs text-ink-3">
            <span>{snapshot.callerName}</span>
            <span aria-hidden="true">·</span>
            <span
              data-tone={distress.tone === "danger" ? "danger" : undefined}
              className={
                distress.tone === "danger"
                  ? "font-medium text-danger"
                  : "text-ink-2"
              }
            >
              Distress: {distress.label}
            </span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          <span className="w-[56px] text-right font-mono text-[18px] font-medium text-ink-1 tabular-nums">
            {clockLabel}
          </span>

          {/* Preserve fixed mute button width across Sim and Phone so timer never shifts */}
          {caps.manualCutIn ? (
            <button
              type="button"
              onClick={onToggleMute}
              aria-label={muted ? "Unmute caller audio" : "Mute caller audio"}
              title={
                muted
                  ? "Unmute caller speech"
                  : "Mute caller speech (timer stays active)"
              }
              className="flex h-8 w-8 items-center justify-center rounded-[4px] border border-hairline bg-plane-2 text-ink-2 transition hover:border-hairline-strong hover:text-ink-1"
            >
              {muted ? (
                <SpeakerSlash className="h-4 w-4 text-ink-3" weight="bold" />
              ) : (
                <SpeakerHigh className="h-4 w-4" weight="bold" />
              )}
            </button>
          ) : (
            <span aria-hidden="true" className="h-8 w-8 shrink-0" />
          )}

          {/* Subtle until pressed; danger progress fill active only during 600ms hold */}
          <button
            type="button"
            {...holdEnd.bind}
            title="Press and hold 0.6s to end call"
            className={`relative h-8 overflow-hidden rounded-[4px] border bg-plane-2 px-3 font-mono text-xs font-medium transition select-none ${
              holdEnd.holding
                ? "border-danger text-ink-1"
                : "border-hairline text-ink-2 hover:border-hairline-strong hover:text-ink-1"
            }`}
          >
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-0 bg-danger/45"
              style={{ width: `${Math.round(holdEnd.progress * 100)}%` }}
            />
            <span className="relative z-10">
              {holdEnd.holding ? "Ending..." : "Hold to end"}
            </span>
          </button>
        </div>
      </div>

      {/* Live audio indicator; manual Cut-In appears only while caller is speaking */}
      <div
        data-hairline
        className="flex min-h-[40px] items-center justify-between gap-2 border-b border-hairline bg-plane-0/40 px-5 py-2 text-xs"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            aria-hidden="true"
            className={`inline-block h-2 w-2 shrink-0 rounded-full ${
              micListening
                ? "bg-danger"
                : callerSpeaking
                  ? "bg-voice"
                  : "bg-ink-3"
            }`}
          />
          <span className="truncate font-mono text-xs text-ink-2">
            {micListening
              ? "Mic live — release Space to transmit"
              : callerSpeaking
                ? "Caller speaking"
                : "Line open · waiting"}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {caps.manualCutIn ? (
            callerSpeaking ? (
              <button
                type="button"
                data-cap="manualCutIn"
                onClick={() => {
                  onManualBargeIn();
                  inputRef.current?.focus();
                }}
                className="rounded-[4px] border border-hairline bg-plane-2 px-2.5 py-1 font-mono text-xs text-ink-1 transition hover:border-hairline-strong"
              >
                Cut in · Space
              </button>
            ) : null
          ) : (
            <span className="font-sans text-[13px] text-ink-3">
              Talk over the caller to cut in
            </span>
          )}
        </div>
      </div>

      {channelMessage && (
        <div
          data-hairline
          className="border-b border-hairline bg-danger/10 px-5 py-1.5 text-xs text-ink-1"
        >
          {channelMessage}
        </div>
      )}

      {/* Continuous Time-Coded Voice Feed */}
      <VoiceLog rows={logRows} callerSpeaking={callerSpeaking} />

      {/* Merged Deterministic Protocol Prompt */}
      <ProtocolPrompt
        nextAction={nextAction}
        caps={caps}
        onSendUtterance={onSendUtterance}
      />

      {/* Flush Simulator Voice/Text Fallback Line (ONLY rendered when caps.textInput) */}
      {caps.textInput && (
        <form
          onSubmit={handleDirectiveSubmit}
          data-cap="textInput"
          data-hairline
          className="flex items-center gap-2 border-t border-hairline bg-plane-0/35 px-5 py-2"
        >
          <label htmlFor="directive-line-input" className="sr-only">
            Speak or type dispatcher directive
          </label>
          <input
            ref={inputRef}
            id="directive-line-input"
            type="text"
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
            placeholder={
              caps.pushToTalk
                ? "Hold SPACE to talk or type directive..."
                : "Type dispatcher directive and press Enter..."
            }
            className="min-w-0 flex-1 bg-transparent text-sm text-ink-1 placeholder:text-ink-3 focus:outline-none"
          />

          {draftText.trim().length > 0 && (
            <button
              type="submit"
              className="shrink-0 font-mono text-xs font-semibold text-ink-1 hover:text-caution"
            >
              ENTER
            </button>
          )}

          {caps.pushToTalk && (
            <button
              type="button"
              onPointerDown={onStartPtt}
              onPointerUp={onStopPtt}
              onPointerLeave={onStopPtt}
              aria-label="Hold to push to talk"
              title="Hold to speak"
              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-[4px] border transition ${
                micListening
                  ? "border-danger bg-danger/20 text-ink-1"
                  : "border-hairline bg-plane-2 text-ink-2 hover:border-hairline-strong"
              }`}
            >
              <Microphone className="h-3.5 w-3.5" weight="bold" />
            </button>
          )}
        </form>
      )}

      {/* 4-Key Recessed Hardware Dispatch Bank */}
      <UnitKeys keys={unitKeys} caps={caps} onDispatchDigit={onDispatchDigit} />
    </div>
  );
}
