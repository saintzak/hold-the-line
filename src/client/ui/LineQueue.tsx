import { useState, type FormEvent } from "react";
import { Check, Copy, Globe, Phone, SpeakerHigh } from "@phosphor-icons/react";
import type {
  ConfigStatusResponse,
  ScenarioId,
  ScenarioSummary,
  SessionSnapshot
} from "../../shared/protocol";

export type IdleChannelMode = "sim" | "pstn" | "webrtc";

interface LineQueueProps {
  config: ConfigStatusResponse | null;
  snapshot: SessionSnapshot;
  selectedMode: IdleChannelMode;
  onSelectMode: (mode: IdleChannelMode) => void;
  onSelectScenario: (id: ScenarioId) => void;
  onAnswerSim: () => void;
  onStartWebRtc: (accessCode: string) => Promise<void>;
  onTriggerOutbound: (accessCode: string, phone: string) => Promise<void>;
  webrtcBusy: boolean;
  errorMessage: string | null;
}

function formatGroupedCode(code: string): string {
  const digits = code.replace(/\D/g, "");
  if (digits.length === 6) {
    return `${digits.slice(0, 3)} ${digits.slice(3)}`;
  }
  return code;
}

function formatDisplayPhone(raw: string): string {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(raw.trim());
  if (m) {
    return `+1 (${m[1]}) ${m[2]}-${m[3]}`;
  }
  return raw;
}

const JUDGE_CODE_STORAGE_KEY = "htl_judge_access_code";

function readStoredJudgeCode(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(JUDGE_CODE_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

export function LineQueue({
  config,
  snapshot,
  selectedMode,
  onSelectMode,
  onSelectScenario,
  onAnswerSim,
  onStartWebRtc,
  onTriggerOutbound,
  webrtcBusy,
  errorMessage
}: LineQueueProps) {
  const [accessCode, setAccessCode] = useState(readStoredJudgeCode);
  const [outboundPhone, setOutboundPhone] = useState("");
  const [callingOutbound, setCallingOutbound] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedPhone, setCopiedPhone] = useState(false);

  function updateAccessCode(next: string) {
    setAccessCode(next);
    if (typeof window === "undefined") return;
    try {
      if (next) {
        window.localStorage.setItem(JUDGE_CODE_STORAGE_KEY, next);
      } else {
        window.localStorage.removeItem(JUDGE_CODE_STORAGE_KEY);
      }
    } catch {
      // Ignore restricted storage
    }
  }

  const scenarios: ScenarioSummary[] = config?.scenarios ?? [];

  function handleCopyPhone() {
    if (!navigator.clipboard || !config?.phoneNumberDisplay) return;
    void navigator.clipboard.writeText(config.phoneNumberDisplay).then(() => {
      setCopiedPhone(true);
      setTimeout(() => setCopiedPhone(false), 1600);
    });
  }

  function handleCopyCode() {
    if (!navigator.clipboard) return;
    void navigator.clipboard.writeText(snapshot.linkCode).then(() => {
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 1600);
    });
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
    <div className="flex h-full min-h-0 flex-col justify-between p-5">
      <div className="flex flex-col gap-4">
        <h1 className="text-lg font-semibold tracking-tight text-ink-1">
          Incoming lines
        </h1>

        <div
          data-hairline
          role="radiogroup"
          aria-label="Priority training lines"
          className="divide-y divide-hairline border-y border-hairline"
        >
          {scenarios.map((sc, idx) => {
            const selected = sc.id === snapshot.scenarioId;
            return (
              <button
                key={sc.id}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => onSelectScenario(sc.id)}
                className={`relative flex w-full items-center justify-between gap-3 px-4 py-4 text-left transition ${
                  selected
                    ? "bg-plane-2 text-ink-1"
                    : "bg-plane-1 text-ink-2 hover:bg-plane-2/50"
                }`}
              >
                {selected && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-y-0 left-0 w-[2px] bg-ink-1"
                  />
                )}
                <div className="flex min-w-0 items-baseline gap-3">
                  <span
                    className={`shrink-0 font-mono text-xs ${
                      selected ? "font-semibold text-ink-1" : "text-ink-3"
                    }`}
                  >
                    LINE {idx + 1}
                  </span>
                  <span
                    data-fit="queue-title"
                    className="truncate text-[16px] font-semibold text-ink-1"
                  >
                    {sc.code}
                  </span>
                </div>
                <span className="shrink-0 font-mono text-xs text-ink-3">
                  {sc.district}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-col gap-3">
        {errorMessage && (
          <div
            data-hairline
            className="border border-danger/60 bg-danger/10 px-3 py-2 text-xs text-ink-1"
          >
            {errorMessage}
          </div>
        )}

        <div
          data-hairline
          role="tablist"
          aria-label="Audio channel"
          className="grid grid-cols-3 border border-hairline bg-plane-0 p-1"
        >
          <button
            role="tab"
            aria-selected={selectedMode === "sim"}
            type="button"
            onClick={() => onSelectMode("sim")}
            className={`relative flex items-center justify-center gap-1.5 rounded-[4px] px-2.5 py-2 text-xs font-medium transition ${
              selectedMode === "sim"
                ? "bg-plane-2 text-ink-1"
                : "text-ink-3 hover:text-ink-1"
            }`}
          >
            <SpeakerHigh className="h-3.5 w-3.5 shrink-0" weight="bold" />
            <span>Simulator</span>
            {selectedMode === "sim" && (
              <span
                aria-hidden="true"
                className="absolute inset-x-2 bottom-0 h-[2px] bg-ink-1"
              />
            )}
          </button>
          <button
            role="tab"
            aria-selected={selectedMode === "pstn"}
            type="button"
            onClick={() => onSelectMode("pstn")}
            className={`relative flex items-center justify-center gap-1.5 rounded-[4px] px-2.5 py-2 text-xs font-medium transition ${
              selectedMode === "pstn"
                ? "bg-plane-2 text-ink-1"
                : "text-ink-3 hover:text-ink-1"
            }`}
          >
            <Phone className="h-3.5 w-3.5 shrink-0" weight="bold" />
            <span>Phone</span>
            {selectedMode === "pstn" && (
              <span
                aria-hidden="true"
                className="absolute inset-x-2 bottom-0 h-[2px] bg-ink-1"
              />
            )}
          </button>
          <button
            role="tab"
            aria-selected={selectedMode === "webrtc"}
            type="button"
            onClick={() => onSelectMode("webrtc")}
            className={`relative flex items-center justify-center gap-1.5 rounded-[4px] px-2.5 py-2 text-xs font-medium transition ${
              selectedMode === "webrtc"
                ? "bg-plane-2 text-ink-1"
                : "text-ink-3 hover:text-ink-1"
            }`}
          >
            <Globe className="h-3.5 w-3.5 shrink-0" weight="bold" />
            <span>Browser call</span>
            {selectedMode === "webrtc" && (
              <span
                aria-hidden="true"
                className="absolute inset-x-2 bottom-0 h-[2px] bg-ink-1"
              />
            )}
          </button>
        </div>

        {selectedMode === "sim" && (
          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={onAnswerSim}
              className="flex h-14 w-full items-center justify-between rounded-[4px] bg-ink-1 px-5 text-sm font-semibold text-plane-0 transition hover:bg-white active:scale-[0.99]"
            >
              <span>Answer line</span>
              <span className="font-mono text-xs text-plane-2">SPACE</span>
            </button>
            <div className="text-xs text-ink-3">
              Local Twilio ConversationRelay frame simulator.
            </div>
          </div>
        )}

        {selectedMode === "pstn" && (
          <div
            data-hairline
            className="flex flex-col gap-3 border border-hairline bg-plane-2 p-4"
          >
            {config?.killSwitchActive ? (
              <div className="flex flex-col gap-2.5 py-0.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-ink-1">
                    Twilio Phone Line
                  </span>
                  <span className="font-mono text-xs text-caution">PAUSED</span>
                </div>
                <p className="text-xs text-ink-3">
                  Live phone line is temporarily paused. Switch to Simulator to
                  run all 3 scenarios immediately.
                </p>
                <button
                  type="button"
                  onClick={() => onSelectMode("sim")}
                  className="inline-flex h-10 w-full items-center justify-center rounded-[4px] bg-ink-1 px-4 text-xs font-semibold text-plane-0 transition hover:bg-white"
                >
                  Switch to Simulator
                </button>
              </div>
            ) : !config?.pstnConfigured ? (
              <div className="flex flex-col gap-2.5 py-0.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-ink-1">
                    Twilio Phone Line
                  </span>
                  <span className="font-mono text-xs text-ink-3">
                    UNCONFIGURED
                  </span>
                </div>
                <p className="text-xs text-ink-3">
                  Live phone dialing is not configured on this deployment. Switch
                  to Simulator to run all 3 scenarios in your browser.
                </p>
                <button
                  type="button"
                  onClick={() => onSelectMode("sim")}
                  className="inline-flex h-10 w-full items-center justify-center rounded-[4px] bg-ink-1 px-4 text-xs font-semibold text-plane-0 transition hover:bg-white"
                >
                  Switch to Simulator
                </button>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-ink-2">
                    Call live AI caller
                  </span>
                  <span className="font-mono text-xs text-ink-3">READY</span>
                </div>

                {config?.phoneNumberDisplay && (
                  <div className="flex items-center justify-between gap-3 border-b border-hairline pb-3">
                    <div className="min-w-0">
                      <div className="text-xs text-ink-3">
                        Twilio US voice line
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[22px] leading-tight font-semibold tracking-tight text-ink-1 tabular-nums sm:text-[26px]">
                        {formatDisplayPhone(config.phoneNumberDisplay)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleCopyPhone}
                      className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-[4px] border border-hairline bg-plane-1 px-3 text-xs font-medium text-ink-1 transition hover:border-hairline-strong"
                    >
                      {copiedPhone ? (
                        <Check className="h-3.5 w-3.5 text-ink-1" weight="bold" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" weight="bold" />
                      )}
                      <span>{copiedPhone ? "Copied" : "Copy"}</span>
                    </button>
                  </div>
                )}

                <div className="text-xs leading-relaxed text-ink-2">
                  Press 1, 2, or 3 to pick an emergency, or press 0 and enter
                  the 6-digit code below to sync this board live.
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs text-ink-3">Board link code</div>
                    <div className="mt-0.5 font-mono text-[20px] leading-tight font-semibold tracking-wider text-ink-1 tabular-nums">
                      {formatGroupedCode(snapshot.linkCode)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleCopyCode}
                    className="inline-flex h-9 items-center gap-1.5 rounded-[4px] border border-hairline bg-plane-1 px-3 text-xs font-medium text-ink-2 transition hover:border-hairline-strong hover:text-ink-1"
                  >
                    {copiedCode ? (
                      <Check className="h-3.5 w-3.5 text-ink-1" weight="bold" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" weight="bold" />
                    )}
                    <span>{copiedCode ? "Copied" : "Copy"}</span>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => onSelectMode("sim")}
                  className="self-start text-xs text-ink-3 underline underline-offset-4 transition hover:text-ink-1"
                >
                  No phone handy? Practice in browser simulator
                </button>
              </>
            )}
          </div>
        )}

        {selectedMode === "webrtc" && (
          <div
            data-hairline
            className="flex flex-col gap-3 border border-hairline bg-plane-2 p-4"
          >
            {config?.killSwitchActive || !config?.webrtcConfigured ? (
              <div className="flex flex-col gap-2.5 py-0.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-ink-1">Browser call</span>
                  <span
                    className={`font-mono text-xs ${
                      config?.killSwitchActive ? "text-caution" : "text-ink-3"
                    }`}
                  >
                    {config?.killSwitchActive ? "PAUSED" : "UNCONFIGURED"}
                  </span>
                </div>
                <p className="text-xs text-ink-3">
                  {config?.killSwitchActive
                    ? "Live browser calling is temporarily paused. Switch to Simulator to run all 3 scenarios immediately."
                    : "Browser calling is not configured on this deployment. Switch to Simulator to run all 3 scenarios in your browser."}
                </p>
                <button
                  type="button"
                  onClick={() => onSelectMode("sim")}
                  className="inline-flex h-10 w-full items-center justify-center rounded-[4px] bg-ink-1 px-4 text-xs font-semibold text-plane-0 transition hover:bg-white"
                >
                  Switch to Simulator
                </button>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <label
                      htmlFor="webrtc-access-code"
                      className="text-xs text-ink-2"
                    >
                      Judge access code
                    </label>
                    {accessCode.length > 0 && (
                      <button
                        type="button"
                        onClick={() => updateAccessCode("")}
                        className="text-xs text-ink-3 underline underline-offset-2 transition hover:text-ink-1"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <span className="font-mono text-xs text-ink-3">
                    WEBRTC READY
                  </span>
                </div>
                <input
                  id="webrtc-access-code"
                  type="password"
                  value={accessCode}
                  onChange={(e) => updateAccessCode(e.target.value)}
                  placeholder="Enter judge access code"
                  className="w-full rounded-[4px] border border-hairline bg-plane-1 px-3 py-2 font-mono text-sm text-ink-1 placeholder:text-ink-3 focus:border-hairline-strong focus:outline-none"
                />
                <p className="text-xs text-ink-3">
                  Judge code is in Devpost testing instructions. No code? Dial
                  the phone number or use Simulator.
                </p>
                <button
                  type="button"
                  disabled={webrtcBusy || !accessCode.trim()}
                  onClick={() => onStartWebRtc(accessCode)}
                  className="flex h-12 w-full items-center justify-center rounded-[4px] bg-ink-1 px-4 text-sm font-semibold text-plane-0 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {webrtcBusy
                    ? "Connecting browser call..."
                    : "Start browser call"}
                </button>

                {config.outboundEnabled && (
                  <form
                    onSubmit={handleOutboundSubmit}
                    data-hairline
                    className="flex gap-2 border-t border-hairline pt-3"
                  >
                    <label htmlFor="outbound-phone" className="sr-only">
                      Outbound callback number
                    </label>
                    <input
                      id="outbound-phone"
                      type="tel"
                      value={outboundPhone}
                      onChange={(e) => setOutboundPhone(e.target.value)}
                      placeholder="+14155550199"
                      className="flex-1 rounded-[4px] border border-hairline bg-plane-1 px-3 py-2 font-mono text-xs text-ink-1 placeholder:text-ink-3 focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={
                        callingOutbound ||
                        !outboundPhone.trim() ||
                        !accessCode.trim()
                      }
                      className="rounded-[4px] border border-hairline bg-plane-1 px-3 py-2 text-xs font-medium text-ink-1 hover:border-hairline-strong disabled:opacity-40"
                    >
                      {callingOutbound ? "Dialing..." : "Call Me"}
                    </button>
                  </form>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
